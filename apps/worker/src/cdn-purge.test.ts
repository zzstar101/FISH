import { describe, expect, test } from 'bun:test'
import { createCdnPurger, createEdgeOnePurger, publicObjectUrl } from './cdn-purge'

describe('publicObjectUrl', () => {
  test('按 S3_PUBLIC_URL + 键拼直链（容忍两侧多余的斜杠）', () => {
    expect(publicObjectUrl('https://s3.example.com/fish', 'listings/a.jpg')).toBe(
      'https://s3.example.com/fish/listings/a.jpg',
    )
    expect(publicObjectUrl('https://s3.example.com/fish/', '/listings/a.jpg')).toBe(
      'https://s3.example.com/fish/listings/a.jpg',
    )
  })
})

describe('createCdnPurger', () => {
  test('transport=none 时不建 client（返回 null，调用方因此不会发请求）', () => {
    expect(createCdnPurger({ transport: 'none' }, 'https://s3.example.com/fish')).toBeNull()
  })

  test('transport=edgeone 时把 zoneId 与公开 URL 接到 CreatePurgeTask', async () => {
    const requests: Array<{ ZoneId: string; Type: string; Targets: string[] }> = []
    const purger = createCdnPurger(
      {
        transport: 'edgeone',
        zoneId: 'zone-3wwbkh30yyhh',
        secretId: 'secret-id',
        secretKey: 'secret-key',
      },
      'https://s3.example.com/fish',
      {
        async CreatePurgeTask(request) {
          requests.push(request)
          return {}
        },
      },
    )

    expect(purger).not.toBeNull()
    await purger?.purgeKeys(['listings/usr_a/med_1.jpg'])
    expect(requests).toEqual([
      {
        ZoneId: 'zone-3wwbkh30yyhh',
        Type: 'purge_url',
        Targets: ['https://s3.example.com/fish/listings/usr_a/med_1.jpg'],
      },
    ])
  })
})

describe('createEdgeOnePurger（#509）', () => {
  test('整批键去重后合并成一次 purge_url 请求', async () => {
    const requests: Array<{ ZoneId: string; Type: string; Targets: string[] }> = []
    const purger = createEdgeOnePurger({
      zoneId: 'zone-3wwbkh30yyhh',
      publicBaseUrl: 'https://s3.example.com/fish',
      client: {
        async CreatePurgeTask(request) {
          requests.push(request)
          return {}
        },
      },
    })

    await purger.purgeKeys([
      'listings/usr_a/med_1.jpg',
      'listings/usr_a/med_1.jpg',
      'listings/usr_b/med_2.png',
    ])

    expect(requests).toEqual([
      {
        ZoneId: 'zone-3wwbkh30yyhh',
        Type: 'purge_url',
        Targets: [
          'https://s3.example.com/fish/listings/usr_a/med_1.jpg',
          'https://s3.example.com/fish/listings/usr_b/med_2.png',
        ],
      },
    ])
  })

  test('空批次不发请求', async () => {
    let calls = 0
    const purger = createEdgeOnePurger({
      zoneId: 'zone-1',
      publicBaseUrl: 'https://s3.example.com/fish',
      client: {
        async CreatePurgeTask() {
          calls += 1
          return {}
        },
      },
    })

    await purger.purgeKeys([])

    expect(calls).toBe(0)
  })

  test('FailedList 的 target 对不上时整批按失败返回，不丢重试', async () => {
    const originalError = console.error
    console.error = () => {}
    try {
      const purger = createEdgeOnePurger({
        zoneId: 'zone-1',
        publicBaseUrl: 'https://s3.example.com/fish',
        client: {
          async CreatePurgeTask() {
            return {
              FailedList: [
                {
                  Reason: '未知 target',
                  Targets: ['https://cdn.example.com/fish/listings/usr_a/med_1.jpg?x=1'],
                },
              ],
            }
          },
        },
      })
      const failedKeys = await purger.purgeKeys([
        'listings/usr_a/med_1.jpg',
        'listings/usr_b/med_2.png',
      ])
      expect(failedKeys).toEqual(['listings/usr_a/med_1.jpg', 'listings/usr_b/med_2.png'])
    } finally {
      console.error = originalError
    }
  })

  test('部分失败返回失败键并写日志，不抛给删除路径', async () => {
    const lines: string[] = []
    const originalError = console.error
    console.error = (...args: unknown[]) => {
      lines.push(args.join(' '))
    }
    try {
      const purger = createEdgeOnePurger({
        zoneId: 'zone-1',
        publicBaseUrl: 'https://s3.example.com/fish',
        client: {
          async CreatePurgeTask() {
            return {
              FailedList: [
                {
                  Reason: '超出刷新配额',
                  Targets: ['https://s3.example.com/fish/listings/usr_a/med_1.jpg'],
                },
              ],
            }
          },
        },
      })
      const failedKeys = await purger.purgeKeys(['listings/usr_a/med_1.jpg'])
      expect(failedKeys).toEqual(['listings/usr_a/med_1.jpg'])
    } finally {
      console.error = originalError
    }

    expect(lines.some((line) => line.includes('超出刷新配额'))).toBe(true)
  })
})
