export function assetStubPlugin() {
  return {
    name: 'openmail-asset-stub',
    setup(builder) {
      builder.onResolve({ filter: /\.(?:png|jpe?g|gif|webp|svg|ico)\?asset$/ }, (args) => ({
        path: args.path,
        namespace: 'openmail-asset-stub'
      }))
      builder.onLoad({ filter: /.*/, namespace: 'openmail-asset-stub' }, (args) => ({
        contents: `export default ${JSON.stringify(args.path)}`,
        loader: 'js'
      }))
    }
  }
}
