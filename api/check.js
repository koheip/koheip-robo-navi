import { checkStep } from "../lib/core.js";
import { handler } from "../lib/vercel.js";
export const config = { maxDuration: 60 };
export default handler(checkStep);
