// Lập kế hoạch và ghi đợt tồn kho, đơn COD mô phỏng tháng 12/2026 trên anh_nguyet.
// Mặc định chỉ đọc. --apply yêu cầu đường dẫn bản sao lưu có SHA-256 đi kèm.
const fs = require("node:fs");
const path = require("node:path");
const mysql = require("mysql2/promise");
const { config } = require("dotenv");
const {
  BATCH, FIRST_DAY, LAST_DAY, sha256, bulkOrderCondition, isSimulation, makeOrderIdentity, buildSimulationTimeline,
} = require("../simulation-orders");
const { hasRealClassifiedVariants, isAllowedVariantSelection, resolveSafeDefaultVariant } = require("../variant-cart-policy");

const backupDirectory = path.resolve(__dirname, "../../database/backups");
const stockNote = `[${BATCH}] Nhập kho phục vụ đồ án`;
const timezoneOffset = 7 * 3600_000;
const days = [];
for (let time = Date.parse(FIRST_DAY); time <= Date.parse(LAST_DAY); time += 86400_000) {
  days.push(new Date(time).toISOString().slice(0, 10));
}

// Chuẩn hóa kiểu ngày hoặc số trước khi lập dữ liệu ghi vào MySQL.
function sqlDate(value) {
  return new Date(Date.parse(value) + timezoneOffset).toISOString().slice(0, 19).replace("T", " ");
}

// Chuẩn hóa kiểu ngày hoặc số trước khi lập dữ liệu ghi vào MySQL.
function decimal(cents) {
  return (cents / 100).toFixed(2);
}

// Chuẩn hóa kiểu ngày hoặc số trước khi lập dữ liệu ghi vào MySQL.
function toCents(value) {
  const cents = Math.round(Number(value) * 100);
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error("Giá hoặc phí vận chuyển không hợp lệ.");
  return cents;
}

// Lập chỉ mục các dòng theo trường chung để tra cứu khi lập kế hoạch.
function group(rows, field) {
  const groups = new Map();
  for (const row of rows) {
    const key = String(row[field]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

// Tạo chuỗi giả ngẫu nhiên lặp lại được từ hạt giống mô phỏng.
function randomFor(seed) {
  let state = parseInt(sha256(seed).slice(0, 8), 16) || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

// Chọn dữ liệu mô phỏng theo điều kiện nghiệp vụ và kế hoạch của đợt tạo.
function weightedPick(values, weight, random) {
  let threshold = random() * values.reduce((sum, value) => sum + weight(value), 0);
  for (const value of values) {
    threshold -= weight(value);
    if (threshold < 0) return value;
  }
  return values.at(-1);
}

// Chọn dữ liệu mô phỏng theo điều kiện nghiệp vụ và kế hoạch của đợt tạo.
function pickPlacement(day, random) {
  const block = weightedPick([
    { start: 7, end: 10, weight: 18 },
    { start: 11, end: 13.5, weight: 19 },
    { start: 14, end: 17.5, weight: 23 },
    { start: 18, end: 23.5, weight: 40 },
  ], (item) => item.weight, random);
  const seconds = Math.floor((block.start + random() * (block.end - block.start)) * 3600);
  return new Date(Date.parse(day + "T00:00:00+07:00") + seconds * 1000).toISOString();
}

// Đọc dữ liệu nguồn cần dùng để kiểm chứng hoặc lập kế hoạch.
function loadBackup(filename) {
  if (!filename) throw new Error("Cần --backup=<tệp .sql đã xác minh> khi áp dụng.");
  const resolved = fs.realpathSync(filename);
  if (path.dirname(resolved) !== fs.realpathSync(backupDirectory) || !resolved.endsWith(".sql")) {
    throw new Error("Bản sao lưu phải nằm trong database/backups.");
  }
  const bytes = fs.readFileSync(resolved);
  const expected = fs.readFileSync(resolved + ".sha256", "utf8").trim();
  if (sha256(bytes) !== expected || !bytes.toString("utf8").includes("-- Dump completed on")) {
    throw new Error("Bản sao lưu không khớp SHA-256 hoặc chưa hoàn tất.");
  }
  return { path: resolved, sha256: expected, bytes: bytes.length };
}

// Đọc dữ liệu nguồn cần dùng để kiểm chứng hoặc lập kế hoạch.
async function readInputs(db, apply) {
  const lock = apply ? " FOR UPDATE" : "";
  const read = async (sql) => (await db.query(sql))[0];
  const [[identity]] = await db.query("SELECT DATABASE() AS name, @@session.foreign_key_checks AS fk");
  if (identity.name !== "anh_nguyet" || Number(identity.fk) !== 1) throw new Error("Sai database hoặc khóa ngoại đang bị tắt.");
  const tableRows = await read("SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'");
  const tableNames = new Set(tableRows.map((row) => row.TABLE_NAME));
  for (const table of ["orders", "order_items", "product_variants", "products", "inventory_movements", "product_reviews"]) {
    if (!tableRows.some((row) => row.TABLE_NAME === table && row.ENGINE === "InnoDB")) throw new Error(`Bảng ${table} cần InnoDB.`);
  }
  const columns = await read("SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('orders','order_items','product_reviews','inventory_movements')");
  const has = (table, column) => columns.some((row) => row.TABLE_NAME === table && row.COLUMN_NAME === column);
  for (const [table, name] of [["orders", "request_fingerprint"], ["orders", "shipping_region_code"], ["order_items", "variant_name_snapshot"], ["inventory_movements", "idempotency_key"]]) {
    if (!has(table, name)) throw new Error(`Thiếu ${table}.${name}, chưa đủ điều kiện ghi.`);
  }
  const users = await read("SELECT id, role, is_active, must_change_password FROM users ORDER BY id" + lock);
  const addresses = await read("SELECT id,user_id,recipient_name,phone,address,is_default FROM user_addresses ORDER BY is_default DESC,id" + lock);
  const regions = await read("SELECT region_code,region_name,fee FROM shipping_regions WHERE is_active=1 AND fee IS NOT NULL" + lock);
  const products = await read("SELECT id,name,category,image,active,stock FROM products ORDER BY id" + lock);
  const variants = await read("SELECT id,product_id,sku,stock,price,image,is_default,is_active,combination_hash FROM product_variants ORDER BY id" + lock);
  const options = await read(`SELECT m.variant_id,g.id AS group_id,g.name,v.id AS value_id,v.value
    FROM product_variant_option_values m JOIN product_option_groups g ON g.id=m.option_group_id
    JOIN product_option_values v ON v.id=m.option_value_id ORDER BY m.variant_id,g.sort_order,g.id${lock}`);
  const previousOrders = await read("SELECT id,customer_id,user_address_id,shipping_region_code,idempotency_key,request_fingerprint,created_at,updated_at,total_amount FROM orders ORDER BY created_at DESC,id DESC" + lock);
  const inbound = await read("SELECT variant_id,quantity,note,idempotency_key FROM inventory_movements WHERE movement_type='inbound' AND (quantity=100 OR note=" + db.escape(stockNote) + ")" + lock);
  const vouchers = await read("SELECT * FROM vouchers WHERE is_active=1 ORDER BY id" + lock);
  const useCounts = await read("SELECT voucher_id,customer_id,COUNT(*) AS uses FROM voucher_redemptions WHERE usage_status <> 'released' GROUP BY voucher_id,customer_id");
  const reviews = await read("SELECT id,customer_id,product_id,rating FROM product_reviews");
  const ledger = tableNames.has("schema_migrations") ? await read("SELECT version FROM schema_migrations WHERE version IN ('021','022')") : [];
  return { users, addresses, regions, products, variants, options, previousOrders, inbound, vouchers, useCounts, reviews,
    queue: { table: tableNames.has("staff_queue_checks"), ledger: ledger.some((row) => row.version === "022") },
    reviewSchema: { order_id: has("product_reviews", "order_id"), is_sample: has("product_reviews", "is_sample"), ledger: ledger.some((row) => row.version === "021") },
  };
}

// Chọn dữ liệu mô phỏng theo điều kiện nghiệp vụ và kế hoạch của đợt tạo.
function chooseAccounts(data) {
  const users = [];
  const excluded = [];
  const addresses = group(data.addresses, "user_id");
  const orders = group(data.previousOrders.filter((order) => !isSimulation(order.request_fingerprint)), "user_address_id");
  const regions = new Map(data.regions.map((row) => [row.region_code, row]));
  for (const user of data.users) {
    if (!user.is_active || (user.role === "employee" && user.must_change_password)) {
      excluded.push({ id: user.id, role: user.role, reason: "Tài khoản khóa hoặc phải đổi mật khẩu trước khi mua." });
      continue;
    }
    let selected;
    for (const address of addresses.get(String(user.id)) || []) {
      if (!address.recipient_name.trim() || !address.address.trim() || !/^\+?[\d ().-]{7,20}$/.test(address.phone.trim())) continue;
      // Dùng khu vực thực tế của lần mua gần nhất cho chính tài khoản và địa chỉ này.
      const prior = orders.get(String(address.id))?.find((order) => order.customer_id === user.id && regions.has(order.shipping_region_code));
      if (prior) {
        selected = { ...user, address, region: regions.get(prior.shipping_region_code) };
        break;
      }
    }
    if (selected) users.push(selected);
    else excluded.push({ id: user.id, role: user.role, reason: "Thiếu địa chỉ đủ dữ liệu hoặc chưa xác minh được khu vực từ lịch sử." });
  }
  return { users, excluded };
}

// Chọn dữ liệu mô phỏng theo điều kiện nghiệp vụ và kế hoạch của đợt tạo.
function chooseVoucher(data, order, voucherUses, customerUses) {
  const { subtotal, customer, random, placedAt } = order;
  if (random() >= 0.28) return null;
  const utc = placedAt.slice(0, 19).replace("T", " ");
  const eligible = data.vouchers.filter((voucher) =>
    voucher.starts_at <= utc && voucher.ends_at >= utc &&
    subtotal >= toCents(voucher.minimum_subtotal) &&
    Number(voucher.used_count) + (voucherUses.get(voucher.id) || 0) < voucher.quantity_limit &&
    (voucher.per_customer_limit === null || (customerUses.get(`${voucher.id}:${customer.id}`) || 0) < voucher.per_customer_limit),
  );
  if (!eligible.length) return null;
  const voucher = eligible[Math.floor(random() * eligible.length)];
  const value = toCents(voucher.discount_value);
  let discount = voucher.discount_type === "fixed" ? value : Math.floor(subtotal * value / 10000);
  if (voucher.maximum_discount !== null && voucher.discount_type === "percentage") {
    discount = Math.min(discount, toCents(voucher.maximum_discount));
  }
  discount = Math.min(discount, subtotal);
  if (discount <= 0) return null;
  voucherUses.set(voucher.id, (voucherUses.get(voucher.id) || 0) + 1);
  const customerKey = `${voucher.id}:${customer.id}`;
  customerUses.set(customerKey, (customerUses.get(customerKey) || 0) + 1);
  return { voucher, discount };
}

// Chuẩn bị kế hoạch đơn COD và cập nhật tồn kho để rà soát trước bước ghi.
function makePlan(data, priorNote) {
  const { users, excluded } = chooseAccounts(data);
  const groupedOptions = group(data.options, "variant_id");
  const stock = new Map();
  const added = new Map();
  const previous100 = data.inbound.filter((row) => Number(row.quantity) === 100 && row.note !== stockNote);
  if (previous100.length && (!priorNote || previous100.some((row) => row.note !== priorNote))) {
    throw new Error("Có biến động nhập 100 chưa xác định được thuộc đợt nào. Dừng trước khi ghi.");
  }
  const oldVariantGroups = group(previous100, "variant_id");
  const stockEntries = group(data.inbound.filter((row) => row.note === stockNote), "variant_id");
  for (const variant of data.variants) {
    const id = String(variant.id);
    const previous = oldVariantGroups.get(id)?.length || 0;
    if (previous > 1 || (previous100.length > 0 && !previous)) throw new Error("Nhật ký nhập 100 không đủ xác minh cho từng phiên bản.");
    variant.options = (groupedOptions.get(id) || []).map(({ variant_id, ...row }) => row);
    const amount = 300 - previous * 100;
    const existing = stockEntries.get(id) || [];
    if (existing.length > 1 || (existing.length === 1 && (
      Number(existing[0].quantity) !== amount ||
      existing[0].idempotency_key !== sha256(`${BATCH}:stock:${id}`)
    ))) throw new Error(`Nhật ký đợt nhập kho không nhất quán ở phiên bản ${id}.`);
    const quantity = existing.length ? 0 : amount;
    stock.set(id, Number(variant.stock) + quantity);
    added.set(id, quantity);
    if (stock.get(id) > 4294967295) throw new Error(`Tồn kho vượt giới hạn ở phiên bản ${id}.`);
  }
  const variantsByProduct = group(data.variants, "product_id");
  const candidates = data.products.filter((product) => product.active).map((product) => {
    const variants = variantsByProduct.get(String(product.id)) || [];
    const sellable = hasRealClassifiedVariants(variants)
      ? variants.filter((variant) => variant.is_active && isAllowedVariantSelection(variants, variant.id))
      : [resolveSafeDefaultVariant(variants)].filter(Boolean);
    return { ...product, variants: sellable };
  }).filter((product) => product.variants.length);
  if (data.products.some((product) => !variantsByProduct.has(String(product.id)))) {
    throw new Error("Có sản phẩm chưa có phiên bản để nhập kho an toàn.");
  }
  const allPlans = [];
  const usageByProduct = new Map();
  const priorOrders = new Map(data.previousOrders.filter((order) => isSimulation(order.request_fingerprint)).map((order) => [order.idempotency_key, order]));
  for (const day of days) {
    for (const customer of users) {
      const identity = makeOrderIdentity(customer.id, day);
      if (priorOrders.has(identity.key)) continue;
      const random = randomFor(identity.key);
      allPlans.push({ day, customer, ...identity, random, placedAt: pickPlacement(day, random) });
    }
  }
  allPlans.sort((left, right) => left.placedAt.localeCompare(right.placedAt));
  const allocated = new Map(stock);
  const voucherUses = new Map();
  const customerUses = new Map(data.useCounts.map((row) => [`${row.voucher_id}:${row.customer_id}`, Number(row.uses)]));
  const previousSimulatedVouchers = data.previousSimulatedVouchers;
  for (const row of previousSimulatedVouchers) {
    const voucher = data.vouchers.find((item) => item.code === row.voucher_code);
    if (!voucher) continue;
    voucherUses.set(voucher.id, (voucherUses.get(voucher.id) || 0) + 1);
    const customerKey = `${voucher.id}:${row.customer_id}`;
    customerUses.set(customerKey, (customerUses.get(customerKey) || 0) + 1);
  }
  const timestamps = new Set(data.previousOrders.map((order) => order.created_at));
  for (const order of allPlans) {
    const { random, customer } = order;
    while (timestamps.has(sqlDate(order.placedAt))) order.placedAt = new Date(Date.parse(order.placedAt) + 1000).toISOString();
    timestamps.add(sqlDate(order.placedAt));
    order.timeline = buildSimulationTimeline(order.placedAt, order.key, customer.region.region_code);
    order.items = [];
    const usedProducts = new Set();
    const usedCategories = new Set();
    const preferred = candidates[customer.id % candidates.length]?.category;
    for (let index = 0; index < 4; index++) {
      const available = candidates.filter((product) =>
        !usedProducts.has(product.id) && product.variants.some((variant) => allocated.get(String(variant.id)) > 0),
      );
      if (!available.length) throw new Error(`Tồn kho chưa đủ để lập 4 dòng khác nhau cho tài khoản #${customer.id}, ngày ${order.day}.`);
      const product = weightedPick(available, (entry) => {
        const variety = usedCategories.has(entry.category) ? 0.55 : 1.4;
        const preference = preferred === entry.category ? 1.3 : 1;
        return variety * preference / (1 + (usageByProduct.get(entry.id) || 0) / 15);
      }, random);
      const variants = product.variants.filter((variant) => allocated.get(String(variant.id)) > 0);
      const variant = variants[Math.floor(random() * variants.length)];
      const id = String(variant.id);
      const draw = random();
      const wanted = draw < 0.65 ? 1 : draw < 0.90 ? 2 : draw < 0.98 ? 3 : 4 + Math.floor(random() * 2);
      const before = allocated.get(id);
      const quantity = Math.min(wanted, before);
      allocated.set(id, before - quantity);
      usedProducts.add(product.id);
      usedCategories.add(product.category);
      usageByProduct.set(product.id, (usageByProduct.get(product.id) || 0) + 1);
      order.items.push({ product, variant, quantity, before, unit: toCents(variant.price) });
    }
    order.subtotal = order.items.reduce((sum, item) => sum + item.quantity * item.unit, 0);
    order.fee = toCents(customer.region.fee);
    order.voucher = chooseVoucher(data, order, voucherUses, customerUses);
    order.total = order.subtotal + order.fee - (order.voucher?.discount || 0);
  }
  return { users, excluded, orders: allPlans, priorOrders, stock, added, remaining: allocated,
    eligibleProducts: candidates.length, previous100: previous100.length,
  };
}

// Ghi nhận dữ liệu hiện tại cần bảo toàn khi bổ sung đơn mô phỏng.
async function protectExistingRows(db, maxIds) {
  const views = [
    ["users", "*"], ["orders", "*"], ["order_items", "*"], ["product_reviews", "*"],
    ["user_addresses", "*"], ["vouchers", "*"], ["voucher_redemptions", "*"], ["inventory_movements", "*"],
    ["products", "id,name,description,price,category,image,featured,active,created_at,product_details"],
    ["product_variants", "id,product_id,sku,price,image,combination_hash,is_default,is_active,created_at"],
  ];
  const hashes = {};
  for (const [table, fields] of views) {
    const [[row]] = await db.query(`SELECT MAX(id) AS max FROM \`${table}\``);
    const max = maxIds?.[table]?.max ?? row.max;
    const [rows] = await db.execute(`SELECT ${fields} FROM \`${table}\` WHERE id <= ? ORDER BY id`, [max ?? 0]);
    hashes[table] = { max, count: rows.length, hash: sha256(JSON.stringify(rows)) };
  }
  return hashes;
}

// Thêm một dòng bằng tham số truy vấn và trả mã để nối các bản ghi liên quan.
async function insert(db, table, fields) {
  const [result] = await db.query("INSERT INTO ?? SET ?", [table, fields]);
  return result.insertId;
}

// Thực thi kế hoạch đã được kiểm chứng trong chế độ ghi.
async function writePlan(db, data, plan) {
  const evidence = [];
  for (const variant of data.variants) {
    const id = String(variant.id);
    const quantity = plan.added.get(id);
    if (!quantity) continue;
    await db.execute("UPDATE product_variants SET stock = ? WHERE id = ?", [plan.stock.get(id), id]);
    await insert(db, "inventory_movements", {
      product_id: variant.product_id, variant_id: id, movement_type: "inbound", quantity,
      stock_before: variant.stock, stock_after: plan.stock.get(id), note: stockNote,
      idempotency_key: sha256(`${BATCH}:stock:${id}`),
      created_at: FIRST_DAY + " 00:00:00",
    });
  }
  for (const order of plan.orders) {
    const { customer } = order;
    const { address, region } = customer;
    const voucher = order.voucher?.voucher;
    // Chụp thông tin voucher trong đơn mô phỏng. Không tiêu hao hạn mức giao dịch thật.
    const orderId = await insert(db, "orders", {
      customer_id: customer.id, user_address_id: address.id,
      recipient_name: address.recipient_name, recipient_phone: address.phone, shipping_address: address.address,
      shipping_region_code: region.region_code, shipping_region_name: region.region_name,
      subtotal: decimal(order.subtotal), shipping_fee: decimal(order.fee), total_amount: decimal(order.total),
      discount_amount: decimal(order.voucher?.discount || 0), status: "completed", payment_method: "cod", payment_status: "unpaid",
      voucher_code: voucher?.code ?? null, voucher_campaign_name: voucher?.campaign_name ?? null,
      voucher_discount_type: voucher?.discount_type ?? null, voucher_discount_value: voucher?.discount_value ?? null,
      idempotency_key: order.key, request_fingerprint: order.fingerprint,
      created_at: sqlDate(order.placedAt), updated_at: sqlDate(order.timeline.completed),
    });
    for (const { product, variant, quantity, before, unit } of order.items) {
      const lineId = await insert(db, "order_items", {
        order_id: orderId, product_id: product.id, product_name: product.name, product_category: product.category,
        product_image: variant.image || product.image || null,
        unit_price: decimal(unit), quantity, line_total: decimal(unit * quantity), item_type: "variant", variant_id: variant.id,
        variant_sku_snapshot: variant.sku, variant_options_snapshot: JSON.stringify(variant.options),
        variant_name_snapshot: variant.options.map((option) => `${option.name}: ${option.value}`).join(" · ") || "Mặc định",
        created_at: sqlDate(order.placedAt),
      });
      const [result] = await db.execute("UPDATE product_variants SET stock = ? WHERE id = ? AND stock = ?", [before - quantity, variant.id, before]);
      if (result.affectedRows !== 1) throw new Error(`Tồn phiên bản ${variant.id} thay đổi ngoài kế hoạch.`);
      await insert(db, "inventory_movements", {
        product_id: product.id, variant_id: variant.id, order_item_id: lineId, movement_type: "sale",
        quantity, stock_before: before, stock_after: before - quantity, note: `[${BATCH}] Đơn hàng #${orderId}`,
        idempotency_key: sha256(`order:${orderId}:item:${lineId}:sale`), created_at: sqlDate(order.placedAt),
      });
    }
    evidence.push({ order_id: orderId, account_id: customer.id, local_day: order.day, tracking_key: order.key, timeline: order.timeline });
  }
  if (plan.orders.length || [...plan.added.values()].some(Boolean)) {
    await db.query("UPDATE products p JOIN (SELECT product_id,SUM(stock) AS total FROM product_variants GROUP BY product_id) v ON v.product_id=p.id SET p.stock=v.total WHERE p.stock<>v.total");
  }
  return evidence;
}

// Đối chiếu những bản ghi vừa tạo với các mục dự kiến trong kế hoạch.
async function verifyWrites(db, data, plan, before) {
  const after = await protectExistingRows(db, before);
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error("Dữ liệu gốc thay đổi ngoài các trường tồn kho, rollback.");
  const condition = bulkOrderCondition("o");
  const [byDay] = await db.query(`SELECT DATE(o.created_at) AS day, COUNT(*) AS n FROM orders o WHERE ${condition} GROUP BY DATE(o.created_at) ORDER BY day`);
  const [[sales]] = await db.query(`SELECT COUNT(*) AS orders, COALESCE(SUM(total_amount),0) AS value, SUM(voucher_code IS NOT NULL) AS vouchers FROM orders o WHERE ${condition}`);
  const [[lines]] = await db.query(`SELECT COUNT(*) AS line_count, COALESCE(SUM(oi.quantity),0) AS units, COUNT(DISTINCT oi.product_id) AS products,
    SUM(oi.variant_id IS NULL OR v.id IS NULL OR oi.product_id <> v.product_id OR oi.line_total <> oi.unit_price * oi.quantity) AS invalid
    FROM orders o JOIN order_items oi ON oi.order_id=o.id LEFT JOIN product_variants v ON v.id=oi.variant_id WHERE ${condition}`);
  const [[badOrders]] = await db.query(`SELECT COUNT(*) AS n FROM orders o
    LEFT JOIN (SELECT order_id,COUNT(*) AS line_count,COUNT(DISTINCT product_id) AS product_count,SUM(line_total) AS subtotal
      FROM order_items GROUP BY order_id) oi ON oi.order_id=o.id
    WHERE ${condition} AND (COALESCE(oi.line_count,0)<>4 OR oi.product_count<>4 OR
      o.subtotal<>oi.subtotal OR o.total_amount<>o.subtotal+o.shipping_fee-o.discount_amount OR
      o.status<>'completed' OR o.payment_method<>'cod' OR o.updated_at<=o.created_at)`);
  const [[badMovements]] = await db.query(`SELECT COUNT(*) AS n FROM (
    SELECT oi.id FROM orders o JOIN order_items oi ON oi.order_id=o.id LEFT JOIN inventory_movements m ON m.order_item_id=oi.id
    WHERE ${condition} GROUP BY oi.id HAVING COUNT(m.id)<>1 OR
    SUM(m.movement_type='sale' AND m.variant_id=oi.variant_id AND m.product_id=oi.product_id AND m.quantity=oi.quantity AND m.stock_before-m.stock_after=oi.quantity)<>1
  ) invalid_movements`);
  const [[badDays]] = await db.query(`SELECT COUNT(*) AS n FROM (
    SELECT customer_id,DATE(o.created_at) FROM orders o WHERE ${condition}
    GROUP BY customer_id,DATE(o.created_at) HAVING COUNT(*)<>1
  ) duplicate_days`);
  const [[stock]] = await db.query(`SELECT SUM(stock) AS remaining,SUM(stock<0) AS negative,
    (SELECT COUNT(*) FROM products p JOIN (SELECT product_id,SUM(stock) AS total FROM product_variants GROUP BY product_id) v ON v.product_id=p.id WHERE p.stock<>v.total) AS mismatched
    FROM product_variants`);
  const [[possibleReviews]] = await db.query(`SELECT COUNT(*) AS unique_customer_product_pairs FROM (
    SELECT o.customer_id,oi.product_id FROM orders o JOIN order_items oi ON oi.order_id=o.id
    JOIN users u ON u.id=o.customer_id AND u.role='customer' AND u.is_active=1
    WHERE ${condition} AND NOT EXISTS (SELECT 1 FROM product_reviews r WHERE r.customer_id=o.customer_id AND r.product_id=oi.product_id)
    GROUP BY o.customer_id,oi.product_id
  ) eligible_reviews`);
  if (Number(lines.invalid) || Number(badOrders.n) || Number(badMovements.n) || Number(badDays.n) || Number(stock.negative) || Number(stock.mismatched) ||
      Number(sales.orders) !== plan.priorOrders.size + plan.orders.length ||
      Number(lines.line_count) !== Number(sales.orders) * 4 ||
      Number(stock.remaining) !== [...plan.remaining.values()].reduce((sum, quantity) => sum + quantity, 0)) {
    throw new Error("Xác minh tồn kho, đơn hàng hoặc nhật ký xuất không đạt, rollback.");
  }
  if (byDay.some((row) => !days.includes(row.day))) throw new Error("Có đơn nằm ngoài phạm vi ngày mô phỏng.");
  const [reviewStats] = await db.query("SELECT rating,COUNT(*) AS n FROM product_reviews GROUP BY rating ORDER BY rating DESC");
  let counts = null;
  if (data.queue.table) {
    const [[row]] = await db.query(`SELECT
      (SELECT COUNT(*) FROM orders o LEFT JOIN staff_queue_checks qc ON qc.check_kind='order' AND qc.target_id=o.id WHERE qc.target_id IS NULL) AS orders,
      (SELECT COUNT(*) FROM product_reviews r INNER JOIN products p ON p.id=r.product_id LEFT JOIN staff_queue_checks qc ON qc.check_kind='review' AND qc.target_id=r.id WHERE qc.target_id IS NULL) AS reviews`);
    counts = row;
  }
  return { byDay, sales, lines, stock, possibleReviews, reviewStats, counts, reviewedRowsPreserved: after.product_reviews.count };
}

// Đọc tùy chọn và điều phối lập kế hoạch hoặc ghi đợt mô phỏng.
async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => !/^--(?:apply|backup=.+|prior-inbound-note=.+)$/.test(arg))) throw new Error("Tham số không hợp lệ.");
  const apply = args.includes("--apply");
  const backup = apply ? loadBackup(args.find((arg) => arg.startsWith("--backup="))?.slice(9)) : null;
  config({ path: path.resolve(__dirname, "../.env"), quiet: true });
  const database = process.env.DB_NAME || "anh_nguyet";
  if (database !== "anh_nguyet") throw new Error("Chỉ hỗ trợ database anh_nguyet.");
  const db = await mysql.createConnection({
    host: process.env.DB_HOST || "localhost", port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root", password: process.env.DB_PASSWORD,
    database, dateStrings: true, supportBigNumbers: true, connectTimeout: 5000,
  });
  let commitStarted = false;
  let stage = "kiểm tra đầu vào";
  try {
    await db.query("SET SESSION time_zone = '+07:00'");
    if (apply) {
      const [[lock]] = await db.execute("SELECT GET_LOCK(?, 0) AS acquired", [BATCH]);
      if (Number(lock.acquired) !== 1) throw new Error("Một phiên đang xử lý đợt mô phỏng này.");
    }
    await db.query(apply ? "START TRANSACTION" : "START TRANSACTION READ ONLY");
    const data = await readInputs(db, apply);
    [data.previousSimulatedVouchers] = await db.query(`SELECT customer_id,voucher_code FROM orders WHERE ${bulkOrderCondition()} AND voucher_code IS NOT NULL`);
    const plan = makePlan(data, args.find((arg) => arg.startsWith("--prior-inbound-note="))?.slice(21));
    const sum = (values) => [...values].reduce((total, number) => total + Number(number), 0);
    const report = {
      mode: apply ? "apply" : "check", batch: BATCH, users: data.users.length,
      roles: Object.fromEntries([...group(data.users, "role")].map(([role, values]) => [role, values.length])),
      eligibleByRole: Object.fromEntries([...group(plan.users, "role")].map(([role, values]) => [role, values.length])),
      eligible: plan.users.length, excluded: plan.excluded, products: data.products.length, variants: data.variants.length,
      productsAvailable: plan.eligibleProducts, stockBefore: sum(data.variants.map((variant) => variant.stock)),
      stockAdded: sum(plan.added.values()), stockAfterInbound: sum(plan.stock.values()), previouslyAdded100: plan.previous100,
      newOrders: plan.orders.length, existingBatchOrders: plan.priorOrders.size,
      plannedByDay: Object.fromEntries(days.map((day) => [day, plan.orders.filter((order) => order.day === day).length])),
      plannedLines: sum(plan.orders.map((order) => order.items.length)),
      plannedUnits: sum(plan.orders.flatMap((order) => order.items.map((item) => item.quantity))),
      plannedValue: decimal(sum(plan.orders.map((order) => order.total))),
      plannedVouchers: plan.orders.filter((order) => order.voucher).length,
      remainingStock: sum(plan.remaining.values()), reviewsBefore: data.reviews.length,
      reviewSchema: data.reviewSchema, queue: data.queue, backup,
    };
    if (!apply) {
      await db.rollback();
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    if (data.reviewSchema.order_id || data.reviewSchema.is_sample) {
      throw new Error("Schema đánh giá khác lần khảo sát. Cần kiểm tra lại phần liên kết và nhận diện trước khi ghi.");
    }
    stage = "lấy dấu vân tay dữ liệu cũ";
    const before = await protectExistingRows(db);
    stage = "ghi tồn kho, đơn và biến động";
    const evidence = await writePlan(db, data, plan);
    stage = "đối soát dữ liệu trước commit";
    report.verified = await verifyWrites(db, data, plan, before);
    const auditPath = path.join(backupDirectory, `${BATCH}-audit-${new Date().toISOString().replace(/\D/g, "")}.json`);
    fs.writeFileSync(auditPath, JSON.stringify({ ...report, originalHashes: before, orders: evidence }, null, 2), { flag: "wx" });
    stage = "commit";
    commitStarted = true;
    await db.commit();
    console.log(JSON.stringify({ ...report, auditPath, committed: true }, null, 2));
  } catch (error) {
    if (!commitStarted) await db.rollback().catch(() => {});
    else console.error("Chưa xác nhận COMMIT. Chạy lại chế độ kiểm tra để đối chiếu mã đợt trước khi ghi.");
    console.error(`Giai đoạn gặp lỗi: ${stage}`);
    throw error;
  } finally {
    await db.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.code || error.message);
    process.exitCode = 1;
  });
}
