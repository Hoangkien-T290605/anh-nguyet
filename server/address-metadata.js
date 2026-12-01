function resolveAddressMetadata(body = {}, existing = {}) {
  const readText = (keys, previous) => {
    for (const key of keys) {
      if (typeof body[key] === "string") {
        return body[key].trim() || null;
      }
    }
    return keys.some((key) => body[key] !== undefined) ? null : previous ?? null;
  };

  return {
    province_name: readText(["province", "province_name"], existing.province_name),
    ward_name: readText(["ward", "ward_name"], existing.ward_name),
    delivery_note: readText(["delivery_note"], existing.delivery_note),
  };
}

module.exports = { resolveAddressMetadata };
