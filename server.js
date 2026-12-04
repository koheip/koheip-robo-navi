// ロボ組み立てナビ — ローカル用サーバー（npm start）
// 中身は lib/core.js。Vercel では api/ のほうが使われる。
import "dotenv/config";
import express from "express";
import { createToken, checkStep, checkPasscode, MODELS } from "./lib/core.js";

const PORT = process.env.PORT || 3000;
if (!process.env.GEMINI_API_KEY) {
  console.error("GEMINI_API_KEY が設定されていません。.env.example を .env にコピーしてキーを入れてください。");
  process.exit(1);
}

const app = express();
app.use(express.json({ limit: "6mb" }));
app.use(express.static("public"));

const wrap = (fn) => async (req, res) => {
  try {
    checkPasscode(req.get("x-app-passcode"));
    res.json(await fn(req.body));
  } catch (e) {
    if (!e.status) console.error(e);
    res.status(e.status || 500).json({ error: e.status ? e.message : "失敗しました：" + (e.message || e) });
  }
};
app.post("/api/token", wrap(createToken));
app.post("/api/check", wrap(checkStep));

app.listen(PORT, () => {
  console.log(`ロボ組み立てナビ: http://localhost:${PORT}`);
  console.log(`Live: ${MODELS.LIVE_MODEL} / チェック: ${MODELS.CHECK_MODEL}`);
});
