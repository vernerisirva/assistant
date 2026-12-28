const LONGEST = 20 * 1024 * 1024;

/** The body of a request to a stand-in: JSON, a form or nothing. */
export async function readRequest(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > LONGEST) throw new Error("The request is too large.");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (bytes.length === 0) return {};
  const type = request.headers["content-type"] ?? "";
  if (type.includes("application/json")) return JSON.parse(bytes.toString("utf8"));
  if (!/form/.test(type)) return { bytes: bytes.length };
  const form = await new Response(bytes, { headers: { "content-type": type } }).formData();
  return Object.fromEntries([...form].map(([name, value]) => [name, typeof value === "string" ? value : `file of ${value.size} bytes`]));
}
