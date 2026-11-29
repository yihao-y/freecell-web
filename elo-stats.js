/* Optional local-only NetCELL Elo index. No Elo records are shipped with the app. */
(function (root) {
  "use strict";
  const DB_NAME = "freecell-netcell-elo-v1";
  const STORE = "levels";
  const GAME_COUNT = 32768;
  const CUTS = [980, 1136, 1254, 1387];
  const BAND_LABELS = [
    "1 · 简单（<980）",
    "2 · 较简单（980–1135）",
    "3 · 中等（1136–1253）",
    "4 · 较困难（1254–1386）",
    "5 · 困难（≥1387）"
  ];

  function tier(elo) {
    if (!Number.isFinite(elo) || elo <= 0) return null;
    return 1 + CUTS.filter(cut => elo >= cut).length;
  }

  function openDB() {
    return new Promise((resolve, reject) => {
      if (!root.indexedDB) {
        reject(new Error("此浏览器不支持 IndexedDB，无法保存 Elo 数据。"));
        return;
      }
      const request = root.indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) {
          request.result.createObjectStore(STORE, { keyPath: "level" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("打开 Elo 数据库失败"));
      request.onblocked = () => reject(new Error("Elo 数据库被其他标签页占用"));
    });
  }

  async function readAll() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const request = tx.objectStore(STORE).getAll();
      request.onsuccess = () => {
        try {
          const result = new Map();
          for (const row of request.result) {
            if (Number.isInteger(row.level) && row.level >= 5 &&
                row.level <= 12 && row.values instanceof ArrayBuffer &&
                row.values.byteLength === GAME_COUNT * 4) {
              result.set(row.level, new Float32Array(row.values));
            }
          }
          resolve(result);
        } catch (err) {
          reject(err);
        }
      };
      request.onerror = () => reject(request.error || new Error("读取 Elo 数据失败"));
      tx.onerror = () => reject(tx.error || new Error("Elo 数据库读取失败"));
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
    });
  }

  async function importFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) throw new Error("没有选择 CSV 文件");
    const parsed = new Map();

    for (const file of files) {
      if (file.size > 40 * 1024 * 1024) {
        throw new Error("CSV 文件过大：" + file.name);
      }
      const lines = (await file.text()).replace(/^\uFEFF/, "").split(/\r?\n/);
      const header = (lines.shift() || "").split(",").map(x => x.trim().toLowerCase());
      const gameIndex = header.indexOf("game");
      const eloIndex = header.indexOf("elo");
      const levelIndex = header.indexOf("level");
      if (gameIndex < 0 || eloIndex < 0) {
        throw new Error(file.name + " 缺少 Game 或 Elo 列");
      }
      const nameMatch = /level[_-]?(\d{1,2})(?:[^0-9]|$)/i.exec(file.name);
      const impliedLevel = nameMatch ? Number(nameMatch[1]) : null;
      if (levelIndex < 0 && (impliedLevel === null || impliedLevel < 5 || impliedLevel > 12)) {
        throw new Error(file.name + " 缺少 Level 列且文件名未指定 level5–level12");
      }
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].trim()) continue;
        const cells = lines[i].split(",").map(x => x.trim());
        const level = levelIndex < 0 ? impliedLevel : Number(cells[levelIndex]);
        const game = Number(cells[gameIndex]);
        const elo = Number(cells[eloIndex]);

        if (!Number.isInteger(level) || level < 5 || level > 12 ||
            !Number.isInteger(game) || game < 0 || game >= GAME_COUNT ||
            !Number.isFinite(elo) || elo <= 0) {
          throw new Error(file.name + " 第 " + (i + 2) + " 行的 Level/Game/Elo 无效");
        }
        let bucket = parsed.get(level);
        if (!bucket) {
          bucket = { values: new Float32Array(GAME_COUNT), seen: new Uint8Array(GAME_COUNT), count: 0 };
          parsed.set(level, bucket);
        }
        if (bucket.seen[game]) {
          throw new Error("难度 " + level + " 的牌号 " + game + " 重复");
        }
        bucket.seen[game] = 1;
        bucket.values[game] = elo;
        bucket.count++;
      }
    }

    for (const [level, bucket] of parsed) {
      if (bucket.count !== GAME_COUNT) {
        throw new Error("难度 " + level + " 只有 " + bucket.count + "/" + GAME_COUNT + " 副牌，未保存任何数据");
      }
    }

    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      for (const [level, bucket] of parsed) {
        store.put({ level, values: bucket.values.buffer });
      }
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error("保存 Elo 数据失败")); };
      tx.onerror = () => { /* onabort reports the failed transaction */ };
    });
    return Array.from(parsed.keys()).sort((a, b) => a - b);
  }

  root.NetCellElo = Object.freeze({
    tier, BAND_LABELS, readAll, importFiles
  });
})(window);
