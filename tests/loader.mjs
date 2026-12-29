export async function resolve(specifier, context, next) {
  if (specifier === "@stream-io/node-sdk") {
    return { url: new URL("./fake-stream-node.mjs", import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
}
