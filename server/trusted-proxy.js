function configureTrustedProxies(app, value = "") {
  const addresses = value
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);

  if (addresses.length) app.set("trust proxy", addresses);
  return addresses;
}

module.exports = { configureTrustedProxies };
