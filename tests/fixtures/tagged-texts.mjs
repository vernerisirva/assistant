/** Every text a source file tags for translation, t`It ends ${date}.`, by its key in the catalogue: "It ends {0}." */
export function taggedTexts(source) {
  const keys = [];
  for (const { index } of source.matchAll(/(?<![\w$.'’`])t`/g)) keys.push(templateAt(source, index + 2).key);
  return keys;
}

/** The template that starts at `at`, after its backtick: its key, and where it ends. */
function templateAt(source, at) {
  let key = "";
  let count = 0;
  for (let index = at; index < source.length; index += 1) {
    if (source[index] === "`") return { key, end: index };
    if (source[index] === "\\") {
      const [escape] = /^\\(?:u\{[\da-f]+\}|u[\da-f]{4}|x[\da-f]{2}|[^])/iu.exec(source.slice(index, index + 12));
      key += escape === "\\`" || escape === "\\$" ? escape[1] : JSON.parse(`"${escape.replace(/^\\x/, "\\u00")}"`);
      index += escape.length - 1;
    } else if (source.startsWith("${", index)) {
      key += `{${count}}`;
      count += 1;
      index = expressionEnd(source, index + 2);
    } else key += source[index];
  }
  throw new Error("a template without an end");
}

/** Where an expression in a template ends: at the brace that closes it. */
function expressionEnd(source, at) {
  let depth = 0;
  for (let index = at; index < source.length; index += 1) {
    const char = source[index];
    if (char === "`") index = templateAt(source, index + 1).end;
    else if (char === '"' || char === "'") index = source.indexOf(char, index + 1);
    else if (char === "{") depth += 1;
    else if (char === "}" && depth === 0) return index;
    else if (char === "}") depth -= 1;
  }
  throw new Error("an expression without an end");
}
