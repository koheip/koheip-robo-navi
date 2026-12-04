// ロボ組み立てナビ — サーバー
// 役割は2つだけ：
//  1. ブラウザが Gemini Live に直接つなぐための「一時トークン」を発行する（本物のAPIキーはサーバーに置いたまま）
//  2. 「これで合ってる？」のときに、高画質の写真を Gemini（通常API）で丁寧にチェックする
import "dotenv/config";
import express from "express";
import { GoogleGenAI, Modality, Type } from "@google/genai";

const PORT = process.env.PORT || 3000;
const LIVE_MODEL = process.env.LIVE_MODEL || "gemini-3.8-live";
const CHECK_MODEL = process.env.CHECK_MODEL || "gemini-3.8-flash";

if (!process.env.GEMINI_API_KEY) {
  console.error("GEMINI_API_KEY が設定されていません。.env.example を .env にコピーしてキーを入れてください。");
  process.exit(1);
}

// 一時トークンは v1alpha のみ対応
const tokenClient = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { apiVersion: "v1alpha" },
});
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const app = express();
app.use(express.json({ limit: "15mb" }));
app.use(express.static("public"));

// ---------- 手順書のチェック ----------
function validateGuide(g) {
  if (!g || typeof g !== "object") return "手順書がありません";
  if (typeof g.title !== "string") return "title がありません";
  if (!Array.isArray(g.steps) || g.steps.length === 0) return "steps がありません";
  if (g.steps.length > 200) return "手順が多すぎます（200まで）";
  for (const [i, s] of g.steps.entries()) {
    if (typeof s.title !== "string" || typeof s.instruction !== "string") {
      return `手順${i + 1} に title か instruction がありません`;
    }
  }
  if (JSON.stringify(g).length > 200_000) return "手順書が大きすぎます";
  return null;
}

function guideAsText(g) {
  const parts = (g.parts || []).map((p) => `- ${p.name}${p.qty ? ` ×${p.qty}` : ""}`).join("\n");
  const steps = g.steps
    .map((s, i) => {
      let t = `手順${i + 1}：${s.title}\n  やること：${s.instruction}`;
      if (s.check) t += `\n  正しくできた状態：${s.check}`;
      if (s.caution) t += `\n  注意：${s.caution}`;
      if (s.power) t += `\n  ※電源に関わる手順（画面での手動確認が必要）`;
      return t;
    })
    .join("\n\n");
  return `【ロボット】${g.title}\n${g.description || ""}\n\n【部品表】\n${parts || "（なし）"}\n\n【手順】\n${steps}`;
}

function systemInstruction(g) {
  return `あなたはロボット組み立ての先生です。ユーザーはスマホやPCのカメラを作業台に向け、両手で作業しながらあなたと声で話します。

ルール：
- 必ず日本語で、短く、はっきり話す。1回の発話は2〜3文まで。手がふさがっている人に向けて話す。
- 指示は下の「手順書」だけを根拠にする。手順書にないことを推測で断言しない。わからないときは「手順書に書いてないので、説明書を確認してください」と言う。
- 今どの手順かはアプリが管理している。手順を進める・戻る・移動するときは必ず関数（next_step / previous_step / go_to_step）を呼ぶ。自分の判断だけで「次は手順○です」と言わない。
- ユーザーが「次」「できた」と言ったら next_step、「戻って」で previous_step、「手順5に」で go_to_step を呼ぶ。
- 「これで合ってる？」「確認して」と言われたら check_current_step を呼ぶ。結果が返ってきたら、その結果をそのまま短く伝える。カメラの映像（1秒1枚・低画質）だけで「合っています」と断言しない。
- 映像で明らかなまちがい（部品の向き、配線の抜け、ネジの付け忘れなど）に気づいたら、自分から短く指摘してよい。ただし自信がないときは「〜に見えますが、確認してもらえますか」と言う。
- 電源に関わる手順では、「電源を入れる前に、画面のチェック項目を自分の目で確認してください」と必ず言う。電池の向きやショートについて、AIの確認だけで大丈夫だと言わない。
- 関数が "blocked" を返したら、その理由（画面で確認が必要など）をユーザーに伝える。

最初に、ロボットの名前と手順1の内容を短く伝えて始めてください。

=== 手順書 ===
${guideAsText(g)}`;
}

const tools = [
  {
    functionDeclarations: [
      { name: "next_step", description: "ユーザーが今の手順を終えたので、次の手順に進む。結果として新しい手順の内容が返る。" },
      { name: "previous_step", description: "一つ前の手順に戻る。" },
      {
        name: "go_to_step",
        description: "指定した番号の手順に移動する（1から数える）。",
        parameters: {
          type: Type.OBJECT,
          properties: { step_number: { type: Type.INTEGER, description: "手順の番号（1から）" } },
          required: ["step_number"],
        },
      },
      {
        name: "check_current_step",
        description: "今の手順が正しくできているか、高画質の写真を撮って詳しくチェックする。ユーザーが「合ってる？」「確認して」と言ったときに呼ぶ。",
      },
    ],
  },
];

// ---------- 1. 一時トークン ----------
app.post("/api/token", async (req, res) => {
  try {
    const guide = req.body?.guide;
    const err = validateGuide(guide);
    if (err) return res.status(400).json({ error: err });

    const token = await tokenClient.authTokens.create({
      config: {
        uses: 1,
        expireTime: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        newSessionExpireTime: new Date(Date.now() + 60 * 1000).toISOString(),
        // 設定ごとロックする（システム指示や関数をブラウザから書き換えられないように）
        liveConnectConstraints: {
          model: LIVE_MODEL,
          config: {
            responseModalities: [Modality.AUDIO],
            systemInstruction: systemInstruction(guide),
            tools,
            inputAudioTranscription: {},
            outputAudioTranscription: {},
          },
        },
      },
    });
    res.json({ token: token.name, model: LIVE_MODEL });
  } catch (e) {
    console.error("token error:", e);
    res.status(500).json({ error: "トークンの発行に失敗しました：" + (e.message || e) });
  }
});

// ---------- 2. 高画質チェック ----------
const checkSchema = {
  type: Type.OBJECT,
  properties: {
    result: { type: Type.STRING, enum: ["ok", "ng", "unsure"], description: "ok=できている, ng=まちがいがある, unsure=写真では判断できない" },
    summary: { type: Type.STRING, description: "ユーザーに伝える一言（日本語、40字以内）" },
    problems: { type: Type.ARRAY, items: { type: Type.STRING }, description: "見つかった問題（日本語）" },
    fix: { type: Type.STRING, description: "直し方（日本語、短く）。問題がなければ空" },
    retake_tip: { type: Type.STRING, description: "unsureのとき、どう撮り直せば判断できるか" },
  },
  required: ["result", "summary"],
};

app.post("/api/check", async (req, res) => {
  try {
    const { guide, stepIndex, imageBase64 } = req.body || {};
    const err = validateGuide(guide);
    if (err) return res.status(400).json({ error: err });
    const step = guide.steps[stepIndex];
    if (!step) return res.status(400).json({ error: "手順の番号が正しくありません" });
    if (typeof imageBase64 !== "string" || imageBase64.length < 100) {
      return res.status(400).json({ error: "画像がありません" });
    }

    const prompt = `あなたはロボット組み立ての検品係です。写真を見て、下の手順が正しくできているか判定してください。
写真から確実に言えることだけを書いてください。見えない・小さすぎる・ピントが合っていない部分があれば、無理に判定せず result を "unsure" にして、撮り直し方を retake_tip に書いてください。
電源・電池・配線の極性に関わることは、少しでも不安があれば "ng" か "unsure" にしてください。

ロボット：${guide.title}
手順${stepIndex + 1}：${step.title}
やること：${step.instruction}
正しくできた状態：${step.check || "（記載なし）"}
注意：${step.caution || "（記載なし）"}`;

    const r = await ai.models.generateContent({
      model: CHECK_MODEL,
      contents: [
        {
          role: "user",
          parts: [{ inlineData: { mimeType: "image/jpeg", data: imageBase64 } }, { text: prompt }],
        },
      ],
      config: { responseMimeType: "application/json", responseSchema: checkSchema },
    });
    let data;
    try {
      data = JSON.parse(r.text);
    } catch {
      data = { result: "unsure", summary: "判定結果を読み取れませんでした", problems: [], fix: "" };
    }
    res.json(data);
  } catch (e) {
    console.error("check error:", e);
    res.status(500).json({ error: "チェックに失敗しました：" + (e.message || e) });
  }
});

app.listen(PORT, () => {
  console.log(`ロボ組み立てナビ: http://localhost:${PORT}`);
  console.log(`Live: ${LIVE_MODEL} / チェック: ${CHECK_MODEL}`);
});
