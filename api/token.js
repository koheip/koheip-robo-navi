import { createToken } from "../lib/core.js";
import { handler } from "../lib/vercel.js";
export default handler(createToken);
