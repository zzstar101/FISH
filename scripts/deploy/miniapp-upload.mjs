#!/usr/bin/env node
/**
 * 生产机（固定 IP）专用微信小程序上传脚本。
 * 安装位置：/opt/fish-miniprogram-ci/upload.mjs
 *
 * 注意：Taro 4 已在构建阶段完成 ES5 转译并通过 check:es5 校验，
 * 因此这里的 compile settings 必须与 apps/miniapp/project.config.json 保持一致
 * （es6: false, es7: false, minifyJS: false, minifyWXSS: true, minifyWXML: true），
 * 严禁让微信二次编译改写产物。
 */

import dns from 'node:dns'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import ci from 'miniprogram-ci'

// 强制走 IPv4 出口，避免 Node 22 Happy Eyeballs 优先走 IPv6 导致不命中微信 IPv4 上传白名单。
dns.setDefaultResultOrder('ipv4first')
if (typeof net.setDefaultAutoSelectFamily === 'function') {
  net.setDefaultAutoSelectFamily(false)
}

function readArg(argv, name) {
  const index = argv.indexOf(name)
  if (index === -1 || !argv[index + 1]) {
    throw new Error(`缺少必填参数 ${name}`)
  }
  return argv[index + 1]
}

function collectJsFiles(rootDir, currentDir = rootDir, result = []) {
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue
    const fullPath = path.join(currentDir, entry.name)
    if (entry.isDirectory()) {
      collectJsFiles(rootDir, fullPath, result)
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      result.push(path.relative(rootDir, fullPath).split(path.sep).join('/'))
    }
  }
  return result
}

/**
 * miniprogram-ci 2.x 的 SummerCompiler 即使在 es6=false / enhance=false 时，
 * 也会对所有未忽略的 .js 文件跑一遍 Babel 并以未压缩格式重排输出，
 * 同时又读取磁盘 project.config.json 的 minified=false（忽略 ci.upload 的 minifyJS），
 * 导致已由 Taro+Webpack 压缩并通过 Acorn ES5 校验的产物被反压缩膨胀 ~530 KB、触发 80200 超限。
 *
 * 将全部已编译 ES5 .js 写入临时目录的 babelSetting.ignore，
 * 让 SummerCompiler 透传 Taro 原始 JS（0 字节改写、上传后自动恢复 project.config.json）。
 */
function patchBabelIgnoreForPrebuiltJs(projectPath) {
  const configPath = path.join(projectPath, 'project.config.json')
  if (!fs.existsSync(configPath)) {
    return () => {}
  }

  const originalRaw = fs.readFileSync(configPath, 'utf8')
  const config = JSON.parse(originalRaw)
  const jsFiles = collectJsFiles(projectPath).sort()

  const existingSetting = config.setting && typeof config.setting === 'object' ? config.setting : {}
  const existingBabel =
    existingSetting.babelSetting && typeof existingSetting.babelSetting === 'object'
      ? existingSetting.babelSetting
      : {}
  const existingIgnore = Array.isArray(existingBabel.ignore) ? existingBabel.ignore : []
  const mergedIgnore = Array.from(new Set([...existingIgnore, ...jsFiles]))

  config.setting = {
    ...existingSetting,
    babelSetting: {
      ...existingBabel,
      ignore: mergedIgnore,
    },
  }
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2))
  console.log(
    `[miniprogram-ci] 已配置 babelSetting.ignore 透传 ${jsFiles.length} 个 Taro ES5 JS 文件`,
  )

  return () => {
    fs.writeFileSync(configPath, originalRaw)
  }
}

async function main() {
  const argv = process.argv.slice(2)
  const appid = readArg(argv, '--appid')
  const projectPath = readArg(argv, '--project')
  const privateKeyPath = readArg(argv, '--key')
  const version = readArg(argv, '--version')
  const desc = readArg(argv, '--desc')
  const robot = Number(argv.includes('--robot') ? readArg(argv, '--robot') : '1')

  const restoreProjectConfig = patchBabelIgnoreForPrebuiltJs(projectPath)
  try {
    const project = new ci.Project({
      appid,
      type: 'miniProgram',
      projectPath,
      privateKeyPath,
      ignores: ['node_modules/**/*'],
    })

    const uploadResult = await ci.upload({
      project,
      version,
      desc,
      robot,
      setting: {
        es6: false,
        es7: false,
        minify: false,
        minifyJS: false,
        minifyWXSS: true,
        minifyWXML: true,
        autoPrefixWXSS: false,
        codeProtect: false,
      },
      onProgressUpdate(info) {
        if (typeof info === 'string') {
          console.log(`[miniprogram-ci] ${info}`)
        } else if (info && info.status === 'done') {
          console.log(`[miniprogram-ci] done: ${info.message ?? ''}`)
        }
      },
    })

    if (uploadResult?.subPackageInfo) {
      console.log('[miniprogram-ci] 分包体积统计：')
      for (const pkg of uploadResult.subPackageInfo) {
        const kb = (Number(pkg.size ?? 0) / 1024).toFixed(1)
        console.log(`  - ${pkg.name}: ${kb} KB`)
      }
    }
  } finally {
    restoreProjectConfig()
  }
}

main().catch((error) => {
  console.error(
    '[miniprogram-ci] 上传失败：',
    error instanceof Error ? error.message : String(error),
  )
  process.exit(1)
})
