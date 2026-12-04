// Vercel の関数用の共通処理
import { checkPasscode } from "./core.js";

export function handler(fn) {
  return async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ error: "POST のみ" });
    try {
      checkPasscode(req.headers["x-app-passcode"]);
      const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
      res.status(200).json(await fn(body));
    } catch (e) {
      if (!e.status) console.error(e);
      res.status(e.status || 500).json({ error: e.status ? e.message : "失敗しました：" + (e.message || e) });
    }
  };
}
