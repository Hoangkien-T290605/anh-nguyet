// Kiểm thử khôi phục mật khẩu, giới hạn đồng thời và thu hồi phiên bằng tài khoản trong bộ nhớ.
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { setImmediate: flush } = require("node:timers/promises");
const { test } = require("node:test");
const bcrypt = require("bcryptjs");
const express = require("express");
const jwt = require("jsonwebtoken");
const mysql = require("mysql2/promise");
const mail = require("nodemailer");

test("khôi phục mật khẩu qua API thật với tài khoản và thư trong bộ nhớ", async (t) => {
  const jwtSecret = "password-recovery-test-secret";
  const oldPassword = "Initial-Secret-1";
  const newPassword = "Updated-Secret-2";
  const oldHash = await bcrypt.hash(oldPassword, 4);
  const accounts = ["customer", "employee", "admin", "locked", "race", "change"].map((role, i) => ({
    id: i + 1,
    email: `${role}@example.invalid`,
    role: ["customer", "employee", "admin"].includes(role) ? role : role === "locked" ? "employee" : "customer",
    is_active: Number(role !== "locked"),
    must_change_password: 0,
    password: oldHash,
    session_version: 0,
  }));
  let time = Date.now();
  t.mock.method(Date, "now", () => time);
  const outbox = new Map();
  const otpFor = (email) => outbox.get(email)?.at(-1);
  const count = (email) => outbox.get(email)?.length || 0;
  const fakePool = {
    async getConnection() {
      return { async ping() {}, async query() {}, async execute() {}, release() {} };
    },
    async query(sql) {
      if (sql === "SHOW TABLES") return [[{ name: "users" }]];
      assert.equal(sql, "SHOW COLUMNS FROM `users`");
      return [["role", "is_active", "must_change_password", "session_version"]
        .map((Field) => ({ Field, Type: Field === "role" ? "enum('customer','employee','admin')" : "int" }))];
    },
    async execute(sql, values) {
      if (sql.startsWith("SELECT") && sql.includes("FROM users WHERE")) {
        return [accounts.filter((row) => row.id === values[0] || row.email === values[0]).map((row) => ({ ...row }))];
      }
      if (sql.includes("SET password = ?, must_change_password = 0")) {
        assert.match(sql, /WHERE id = \? AND BINARY password = BINARY \?/);
        const [password, id, previous] = values;
        const account = accounts.find((row) => row.id === id && row.password === previous);
        if (!account) return [{ affectedRows: 0 }];
        account.password = password;
        account.must_change_password = 0;
        return [{ affectedRows: 1 }];
      }
      assert.match(sql, /UPDATE users SET password = \?, session_version = session_version \+ 1/);
      assert.match(sql, /WHERE id = \? AND BINARY email = BINARY \? AND BINARY password = BINARY \? AND session_version = \? AND is_active = 1/);
      const [password, id, email, previous, version] = values;
      const row = accounts.find((account) => account.id === id && account.email === email &&
        account.password === previous && account.session_version === version && account.is_active);
      if (!row) return [{ affectedRows: 0 }];
      row.password = password;
      row.session_version += 1;
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(mysql, "createPool", () => fakePool);
  t.mock.method(mail, "createTransport", () => ({
    async sendMail({ to, text }) {
      const messages = outbox.get(to) || [];
      messages.push(text.match(/\b\d{6}\b/)[0]);
      outbox.set(to, messages);
    },
  }));
  for (const [key, value] of Object.entries({
    DB_PASSWORD: "memory", JWT_SECRET: jwtSecret, SMTP_HOST: "smtp.invalid",
    SMTP_FROM: "sender@example.invalid", ANH_NGUYET_LOCAL_WEBSITE: "0",
  })) process.env[key] = value;

  // Chạy đúng routes từ server.js. Mô phỏng MySQL và SMTP, bỏ health check lúc khởi động.
  const listen = express.application.listen;
  let markListening;
  const listening = new Promise((resolve) => { markListening = resolve; });
  t.mock.method(express.application, "listen", function () {
    const server = listen.call(this, 0, "127.0.0.1");
    markListening(server);
    return server;
  });
  require("../server");
  const server = await listening;
  t.after(() => new Promise((resolve) => server.close(resolve)));
  if (!server.listening) await once(server, "listening");
  const api = `http://127.0.0.1:${server.address().port}/api/auth`;
  // Gửi yêu cầu JSON đến API đang kiểm thử, kèm JWT khi cần kiểm tra phiên.
  async function call(path, data, token) {
    const endpoint = path.startsWith("/api/") ? new URL(path, api) : api + path;
    const response = await fetch(endpoint, {
      ...(data && { method: "POST", body: JSON.stringify(data) }),
      headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    });
    await flush();
    return { status: response.status, body: await response.json() };
  }
  // Gửi JSON đến API khôi phục, không gắn token phiên đăng nhập.
  const post = (path, data) => call("/forgot-password/" + path, data);
  const request = (email) => post("request-otp", { email });
  const verify = (email, otp) => post("verify-otp", { email, otp });
  const reset = (email, resetToken, password = newPassword, confirm = password) =>
    post("reset", { email, resetToken, new_password: password, confirm_password: confirm, role: "admin", id: 3 });
  const login = (email, password) => call("/login", { email, password });
  const wrong = (otp) => otp === "000000" ? "000001" : "000000";

  await t.test("phản hồi giống nhau cho email tồn tại, không tồn tại và bị khóa", async () => {
    const existing = await request(accounts[0].email);
    assert.deepEqual(existing, await request("missing@example.invalid"));
    assert.deepEqual(existing, await request(accounts[3].email));
    assert.equal(existing.body.retryAfter, 60);
    assert.deepEqual(Object.keys(existing.body).sort(), ["message", "retryAfter", "success"]);
    assert.match(otpFor(accounts[0].email), /^\d{6}$/);
    assert.equal(otpFor(accounts[3].email), undefined);
    assert.equal(count("missing@example.invalid"), 0);
    assert.equal((await request("invalid")).status, 400);
  });

  await t.test("gửi lại, hết hạn 5 phút, giới hạn gửi và 5 lần đoán", async () => {
    const { email } = accounts[0];
    const original = otpFor(email);
    assert.equal((await request(email)).body.retryAfter, 60);
    assert.equal(count(email), 1);
    time += 60_000;
    await request(email);
    const current = otpFor(email);
    assert.equal(count(email), 2);
    assert.notEqual(original, current);
    assert.equal((await verify(email, original)).status, 400);
    for (let i = 0; i < 4; i++) assert.equal((await verify(email, wrong(current))).status, 400);
    assert.equal((await verify(email, current)).status, 400);
    time += 60_000;
    await request(email);
    time += 300_000;
    assert.equal((await verify(email, otpFor(email))).status, 400);
    assert.equal((await request(email)).status, 429);
    time += 15 * 60_000;
  });

  await t.test("cả ba vai trò, mật khẩu, quyền một lần và thu hồi JWT cũ", async () => {
    for (const account of accounts.slice(0, 3)) {
      time += 15 * 60_000;
      const { email, role, id } = account;
      const old = await login(email, oldPassword);
      assert.equal(old.status, 200);
      const legacy = jwt.sign({ id, email }, jwtSecret, { expiresIn: "7d" });
      assert.equal((await call("/me", null, legacy)).status, 200);
      await request(email);
      assert.equal((await reset(email)).status, 400);
      const code = otpFor(email);
      const verified = await verify(email, code);
      assert.equal(verified.status, 200);
      const token = verified.body.resetToken;
      assert.equal((await verify(email, code)).status, 400);
      assert.equal((await reset(accounts[3].email, token)).status, 400);
      assert.equal((await reset(email, token, "short")).status, 400);
      assert.equal((await reset(email, token, "ệ".repeat(25))).status, 400);
      assert.equal((await reset(email, token, newPassword, "Mismatch-123")).status, 400);
      assert.equal((await reset(email, token, oldPassword)).status, 400);
      const updated = await reset(email, token);
      assert.equal(updated.status, 200);
      assert.equal(updated.body.token, undefined);
      assert.equal((await reset(email, token)).status, 400);
      assert.equal((await login(email, oldPassword)).status, 401);
      const fresh = await login(email, newPassword);
      assert.equal(fresh.status, 200);
      assert.equal(fresh.body.user.role, role);
      assert.equal((await call("/me", null, old.body.token)).status, 401);
      assert.equal((await call("/api/cart", null, old.body.token)).status, 401);
      assert.equal((await call("/api/admin/inventory", null, old.body.token)).status, 401);
      assert.equal((await call("/addresses", null, old.body.token)).status, 401);
      assert.equal((await call("/me", null, legacy)).status, 401);
      assert.equal((await call("/me", null, fresh.body.token)).status, 200);
    }
  });

  await t.test("quyền hết hạn, tài khoản khóa giữa luồng và cập nhật đồng thời", async () => {
    time += 15 * 60_000;
    const account = accounts[4];
    await request(account.email);
    let verified = await verify(account.email, otpFor(account.email));
    time += 300_000;
    assert.equal((await reset(account.email, verified.body.resetToken)).status, 400);
    await request(account.email);
    verified = await verify(account.email, otpFor(account.email));
    account.is_active = 0;
    assert.equal((await reset(account.email, verified.body.resetToken)).status, 400);
    assert.equal(account.password, oldHash);
    assert.equal(account.is_active, 0);
    account.is_active = 1;
    time += 60_000;
    await request(account.email);
    verified = await verify(account.email, otpFor(account.email));
    const results = await Promise.all([
      reset(account.email, verified.body.resetToken),
      reset(account.email, verified.body.resetToken, "Other-Secret-3"),
    ]);
    assert.deepEqual(results.map((item) => item.status).sort(), [200, 400]);
    assert.equal(account.session_version, 1);
  });

  await t.test("đổi mật khẩu trong tài khoản vẫn hoạt động và OTP tách theo mục đích", async () => {
    const { email } = accounts[5];
    const session = (await login(email, oldPassword)).body.token;
    const sent = await call("/change-password/request-otp", {
      current_password: oldPassword, new_password: newPassword, confirm_password: newPassword,
    }, session);
    assert.equal(sent.status, 200);
    const otp = otpFor(email);
    assert.equal((await verify(email, otp)).status, 400);
    assert.equal((await call("/change-password/verify-otp", { otp }, session)).status, 200);
    assert.equal((await login(email, newPassword)).status, 200);
    assert.equal((await call("/me", null, session)).status, 200);
  });

  await t.test("yêu cầu OTP song song chỉ gửi một thư và cấp một quyền đặt lại", async () => {
    time += 15 * 60_000;
    const { email } = accounts[5];
    const before = count(email);
    const requests = await Promise.all(Array.from({ length: 8 }, () => request(email)));
    assert.ok(requests.every(({ status }) => status === 200));
    assert.equal(count(email), before + 1);
    const otp = otpFor(email);
    const session = (await login(email, newPassword)).body.token;
    const register = await call("/register", {
      full_name: "Tài khoản đã có", email, password: oldPassword, otp,
    });
    assert.equal(register.status, 409);
    assert.equal((await call("/change-password/verify-otp", { otp }, session)).status, 400);
    const verifications = await Promise.all(Array.from({ length: 8 }, () => verify(email, otp)));
    assert.equal(verifications.filter(({ body }) => body.resetToken).length, 1);
    assert.equal(verifications.filter(({ status }) => status === 400).length, 7);
    time += 60_000;
    await request(email);
    const resent = otpFor(email);
    await Promise.all(Array.from({ length: 6 }, () => verify(email, wrong(resent))));
    assert.equal((await verify(email, resent)).status, 400);
  });
});
