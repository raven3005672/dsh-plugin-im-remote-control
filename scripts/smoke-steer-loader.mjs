// Resolve the Feishu SDK to a keyless, in-memory double for the steer smoke.
// Only the test process uses this loader; the built plugin keeps its real SDK.
export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@larksuiteoapi/node-sdk') {
    return {
      url: new URL('./smoke-steer-fake-sdk.mjs', import.meta.url).href,
      shortCircuit: true,
    }
  }
  return nextResolve(specifier, context)
}
