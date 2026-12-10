import { writeFileSync } from 'node:fs'
import { extname, join, relative } from 'node:path'
import type { BuildOptions, Metafile, Plugin } from 'esbuild'

type Outputs = Metafile['outputs']
type Manifest = Record<string, string | undefined>

export interface ManifestPluginOptions {
  /** Manifest filename written into `outdir`. Default: `"manifest.json"`. */
  filename?: string
  /**
   * Prefix applied to non-entrypoint assets whose input path lives inside a
   * `node_modules/` directory. Pass `false` to keep the original path.
   * Default: `""` (strips the `node_modules/` prefix).
   */
  nodeModulesPrefix?: string | false
}

const defaultOptions = {
  filename: 'manifest.json',
  nodeModulesPrefix: '' as string | false,
} satisfies Required<ManifestPluginOptions>

const name = 'manifestPlugin'

export default function manifestPlugin(options: ManifestPluginOptions = {}): Plugin {
  const { filename, nodeModulesPrefix } = { ...defaultOptions, ...options }

  return {
    name,
    setup(build) {
      const { entryPoints, outdir, absWorkingDir, outExtension } = build.initialOptions

      if (outdir === undefined) {
        throw buildError('outdir option is required')
      }
      if (absWorkingDir === undefined) {
        throw buildError('absWorkingDir option is required')
      }

      const entryOutputNames = collectEntryNames(entryPoints)
      const jsExt = outExtension?.['.js'] ?? '.js'
      const cssExt = outExtension?.['.css'] ?? '.css'

      const manifestFilePath = join(outdir, filename)
      const relativeOutDir = relative(absWorkingDir, outdir)

      build.initialOptions.metafile = true

      function generateManifest(outputs: Outputs): Manifest {
        return {
          ...getEntryPointsManifest(outputs),
          ...getAssetsManifest(outputs),
        }
      }

      function getEntryPointsManifest(outputs: Outputs): Manifest {
        const manifest: Manifest = {}
        const paths = Object.keys(outputs).map(outputPath => relative(relativeOutDir, outputPath))

        for (const name of entryOutputNames) {
          // A JS entry point may produce a sibling CSS file (and a CSS entry point no JS file).
          // Missing outputs end up as `undefined` and are dropped when serializing the manifest.
          for (const ext of [jsExt, cssExt]) {
            const regExp = entryOutputRegExp(name, ext)
            manifest[`${name}${ext}`] = paths.find(path => regExp.test(path))
          }
        }

        return manifest
      }

      function getAssetsManifest(outputs: Outputs): Manifest {
        const manifest: Manifest = {}

        for (const [buildPath, { entryPoint, inputs }] of Object.entries(outputs)) {
          const sourcePaths = Object.keys(inputs)

          if (!entryPoint && sourcePaths.length === 1) {
            const [rawPath] = sourcePaths as [string]
            const sourcePath =
              nodeModulesPrefix === false
                ? rawPath
                : rawPath.replace(/^([^/]+\/)*?node_modules\//, nodeModulesPrefix)
            manifest[sourcePath] = relative(relativeOutDir, buildPath)
          }
        }

        return manifest
      }

      function serializeManifest(manifest: Manifest): string {
        return JSON.stringify(manifest, null, 2)
      }

      build.onEnd(result => {
        if (result.metafile) {
          const manifest = generateManifest(result.metafile.outputs)
          const json = serializeManifest(manifest)

          writeFileSync(manifestFilePath, json)
        }
      })
    },
  }
}

function buildError(message: string): Error {
  return new Error(`${name}: ${message}`)
}

// Normalises the three forms that esbuild accepts for `entryPoints` into a
// flat list of output names (without extension) so the rest of the plugin can iterate uniformly.
//
// Array example:
//   entryPoints: ['home.ts', 'settings.ts'],
//
// Array of objects example
//   entryPoints: [
//     { out: 'out1', in: 'home.ts'},
//     { out: 'out2', in: 'settings.ts'},
//   ],
//
// Plain object example
//   entryPoints: { bundle: 'application.ts' },
//
// See https://esbuild.github.io/api/#entry-points
// (and https://github.com/evanw/esbuild/blob/6a794dff68e6a43539f6da671e3080efdf11ca70/lib/shared/common.ts#L362 for the last undocumented variant)

function collectEntryNames(entryPoints: BuildOptions['entryPoints']): string[] {
  if (entryPoints === undefined) {
    throw buildError('entryPoints option is required')
  }
  if (Array.isArray(entryPoints)) {
    return entryPoints.map(entry =>
      typeof entry === 'string' ? withoutExtension(entry) : entry.out,
    )
  }
  return Object.keys(entryPoints)
}

function withoutExtension(path: string): string {
  return path.slice(0, path.length - extname(path).length)
}

// Builds a RegExp matching the output path esbuild generates for an entry point with the
// default `entryNames` pattern (`[name]`), optionally followed by a `-[hash]`.
function entryOutputRegExp(name: string, ext: string): RegExp {
  const hashRegex = '[A-Z0-9]{8,}'
  return new RegExp(`^${escapeRegExp(name)}(-${hashRegex})?${escapeRegExp(ext)}$`)
}

function escapeRegExp(string: string): string {
  return string.replace(/[-\\^$*+?.()|[\]{}/]/g, '\\$&')
}
