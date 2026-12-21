// Trae CN SQLCipher 数据库密钥常量（本机 Trae CN 2026-12-22 内存扫描校验得到，32 字节原始密钥 hex）
// 说明：仅用于只读解密 %APPDATA%\Trae CN\ModularData\ai-agent\database.db；Trae 更换密钥或换机时需重新扫描更新
const traeDb = {
  encKeyHex: '3605f6691095a993f03d5009c918352ef5be31ae31e8f000212b81ff058da773',
  sessionId: '6b28a4f850dfa003fe476544',
};

module.exports = { traeDb };
