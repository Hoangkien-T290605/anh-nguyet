// Chuẩn hóa từ khóa tiếng Việt và so khớp tên sản phẩm trong danh mục.
export function normalizeSearchText(value = "") {
  return String(value)
    .toLocaleLowerCase("vi")
    .normalize("NFC")
    .trim()
    .replace(/\s+/g, " ");
}

// Gấp dấu tiếng Việt để hỗ trợ tìm cả từ khóa không dấu.
export function foldSearchText(value = "") {
  return normalizeSearchText(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d");
}

// Chuẩn hóa từ khóa một lần để tái sử dụng khi lọc danh sách.
export function createProductSearchMatcher(products, value = "") {
  const query = foldSearchText(value);
  if (!query) return () => true;

  const words = query.split(" ");
  const names = new Map(products.map((product) => [product, foldSearchText(product.name)]));
  const searchByFirstWord =
    words.length === 1 &&
    products.some((product) => names.get(product).split(" ", 1)[0].startsWith(query));

  return (product) => {
    const name = names.get(product) ?? foldSearchText(product.name);
    if (searchByFirstWord)
      return name.split(" ", 1)[0].startsWith(query);
    if (name.includes(query)) return true;
    return words.length > 1 && words.every((word) => name.includes(word));
  };
}
