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
import net from 'node:net'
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

async function main() {
  const argv = process.argv.slice(2)
  const appid = readArg(argv, '--appid')
  const projectPath = readArg(argv, '--project')
  const privateKeyPath = readArg(argv, '--key')
  const version = readArg(argv, '--version')
  const desc = readArg(argv, '--desc')
  const robot = Number(argv.includes('--robot') ? readArg(argv, '--robot') : '1')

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
}

main().catch((error) => {
  console.error(
    '[miniprogram-ci] 上传失败：',
    error instanceof Error ? error.message : String(error),
  )
  process.exit(1)
})
