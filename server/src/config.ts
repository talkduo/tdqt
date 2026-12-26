export const config = {
  host: process.env.HOST || "0.0.0.0",
  port: Number(process.env.PORT || 3000),
  sqlitePath:
    process.env.SQLITE_PATH || require("node:path").resolve(__dirname, "../../data/tdqt.db"),
  logLevel: process.env.LOG_LEVEL || "info",
};
