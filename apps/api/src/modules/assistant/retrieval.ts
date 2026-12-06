/**
 * 检索展开与打分：把用户口语里的简称、概念词展开成商品标题里真会出现的词，
 * 再按命中位置打分排序。没有这层，用户说「高数」「零食」时 ILIKE 一个词都
 * 匹配不上「同济大学高等数学第七版上册」这类真实标题，助手只会回一句没找到。
 *
 * 两张表都是**代码常量**（与 platformGuide 同口径）：词表随发版迭代，不进数据库、
 * 不做后台可配；新增词条时在本文件加一行并补 retrieval.test.ts 用例。
 */

/** 简称 → 全称：课程与考试类简称，展开词就是教材/资料标题里的写法。 */
export const ASSISTANT_ALIASES: Record<string, string[]> = {
  高数: ['高等数学'],
  线代: ['线性代数'],
  概率论: ['概率论与数理统计', '概率统计'],
  大物: ['大学物理'],
  马原: ['马克思主义基本原理'],
  毛概: ['毛泽东思想和中国特色社会主义理论体系概论'],
  近现代史: ['中国近现代史纲要'],
  四级: ['英语四级', '大学英语四级'],
  六级: ['英语六级', '大学英语六级'],
  计网: ['计算机网络'],
  计组: ['计算机组成原理'],
  数据结构: ['数据结构'],
  电路: ['电路分析', '电路原理'],
}

/** 概念词 → 具体品类词：用户说的是品类，标题里写的是具体东西。 */
export const ASSISTANT_CONCEPTS: Record<string, string[]> = {
  零食: [
    '薯片',
    '辣条',
    '饼干',
    '坚果',
    '糖果',
    '巧克力',
    '饮料',
    '泡面',
    '方便面',
    '瓜子',
    '果冻',
  ],
  贴膜: ['钢化膜', '保护膜'],
  耳机: ['蓝牙耳机', '有线耳机', '头戴式耳机'],
  充电器: ['充电头', '数据线', '充电线'],
  鼠标: ['无线鼠标', '有线鼠标'],
  键盘: ['机械键盘', '无线键盘'],
  教材: ['课本', '辅导书', '习题集'],
  球拍: ['羽毛球拍', '乒乓球拍', '网球拍'],
}

/**
 * 展开检索词：核心词本身 + 命中的简称/概念展开。
 * 命中判定是「核心词包含表里的键」（如「高数教材」含「高数」），不要求全等，
 * 因为用户很少只发一个光秃秃的简称。
 */
export function expandTerms(core: string): string[] {
  const terms = new Set<string>([core])
  for (const table of [ASSISTANT_ALIASES, ASSISTANT_CONCEPTS]) {
    for (const [key, expansions] of Object.entries(table)) {
      if (core.includes(key)) {
        // 键本身也是检索词：「旧教材」要能命中关键词就是「教材」的许愿/标题
        terms.add(key)
        for (const expansion of expansions) terms.add(expansion)
      }
    }
  }
  // 复合词的词尾通常是品类名词（「二手相机」的「相机」）：带上它，
  // 免得整串只作子串匹配、在真实标题上零命中。但只认已知品类词——
  // 随便截尾会造出「行车」「影仪」这类噪声词，白占粗召回的候选窗。
  const suffix = core.slice(-2)
  if (core.length >= 3 && CATEGORY_TAILS.has(suffix)) terms.add(suffix)
  return [...terms]
}

/** 已知品类词尾：两张展开表的键与值，外加表里没收录的常见品类。 */
const CATEGORY_TAILS = new Set<string>([
  ...Object.keys(ASSISTANT_ALIASES),
  ...Object.keys(ASSISTANT_CONCEPTS),
  ...Object.values(ASSISTANT_ALIASES).flat(),
  ...Object.values(ASSISTANT_CONCEPTS).flat(),
  '相机',
  '手机',
  '电脑',
  '平板',
  '衣服',
  '台灯',
  '书包',
  '雨伞',
  '被子',
  '椅子',
  '吉他',
  '手表',
  '风扇',
  '鞋子',
  '裤子',
  '帽子',
  '眼镜',
  '水杯',
])

export type ScorableCandidate = { title: string; description: string; createdAt: Date }

/**
 * 打分：标题命中权重远高于描述（标题才是卖家写给搜索看的）；核心词命中再加权，
 * 保证「用户原话那件」排在展开词命中的前面。0 分 = 没命中，剔除。
 */
export function scoreCandidate(
  candidate: ScorableCandidate,
  terms: string[],
  core: string,
): number {
  let score = 0
  const title = candidate.title.toLowerCase()
  const description = candidate.description.toLowerCase()
  for (const term of terms) {
    const needle = term.toLowerCase()
    const isCore = term === core
    if (title.includes(needle)) score += isCore ? 5 : 3
    if (description.includes(needle)) score += isCore ? 2 : 1
  }
  return score
}

/** 打分排序取前 limit 条：分数降序，同分按上架时间降序（新的在前）。 */
export function rankCandidates<T extends ScorableCandidate>(
  candidates: T[],
  terms: string[],
  core: string,
  limit: number,
): T[] {
  return candidates
    .map((candidate) => ({ candidate, score: scoreCandidate(candidate, terms, core) }))
    .filter((entry) => entry.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score || b.candidate.createdAt.getTime() - a.candidate.createdAt.getTime(),
    )
    .slice(0, limit)
    .map((entry) => entry.candidate)
}
