import { COSMETIC_CATALOG } from '@fish/contracts/growth/cosmetics'
import type { UpdateGrowthAppearance } from '@fish/contracts/growth/schema'
import type { Db } from '@fish/db/client'
import { computeTier } from '@fish/db/growth/credit'
import { type GrowthTransaction, lockGrowthProfiles } from '@fish/db/growth/store'
import { userCosmeticUnlocks, userGrowthProfiles } from '@fish/db/schema/growth'
import { users } from '@fish/db/schema/users'
import { eq } from 'drizzle-orm'
import { GrowthAccountUnavailable } from './errors'

const appearanceColumns = {
  equippedCardSkin: userGrowthProfiles.equippedCardSkin,
  equippedAvatarFrame: userGrowthProfiles.equippedAvatarFrame,
  equippedTitle: userGrowthProfiles.equippedTitle,
}

const slots = [
  ['cardSkin', 'equippedCardSkin'],
  ['avatarFrame', 'equippedAvatarFrame'],
  ['title', 'equippedTitle'],
] as const

export class CosmeticError extends Error {
  constructor(
    readonly status: 403 | 422,
    readonly code: 'COSMETIC_NOT_UNLOCKED' | 'INVALID_COSMETIC_CODE',
  ) {
    super(code === 'COSMETIC_NOT_UNLOCKED' ? '该装扮尚未解锁' : '装扮代码与槽位不匹配')
  }
}

function grantsOf(db: Db | GrowthTransaction, userId: string) {
  return db
    .select({ code: userCosmeticUnlocks.cosmeticCode, at: userCosmeticUnlocks.unlockedAt })
    .from(userCosmeticUnlocks)
    .where(eq(userCosmeticUnlocks.userId, userId))
    .orderBy(userCosmeticUnlocks.cosmeticCode)
}

export function createAppearanceService(db: Db) {
  return {
    async cosmetics(userId: string) {
      const [row] = await db
        .select({
          ...appearanceColumns,
          authStatus: users.authStatus,
          totalExp: userGrowthProfiles.totalExp,
        })
        .from(users)
        .leftJoin(userGrowthProfiles, eq(users.id, userGrowthProfiles.userId))
        .where(eq(users.id, userId))
      if (!row) throw new GrowthAccountUnavailable()
      const { authStatus, totalExp, ...equipped } = row
      const tier = computeTier(authStatus, totalExp ?? 0)
      const grants = new Map((await grantsOf(db, userId)).map(({ code, at }) => [code, at]))
      return {
        tier,
        equipped: { ...equipped, unlockedExtraCodes: [...grants.keys()] },
        items: COSMETIC_CATALOG.map((item) => ({
          ...item,
          unlocked: item.unlockMode === 'TIER' ? tier >= item.requiredTier : grants.has(item.code),
          unlockedAt:
            item.unlockMode === 'GRANT' ? (grants.get(item.code)?.toISOString() ?? null) : null,
        })),
      }
    },

    updateAppearance(userId: string, input: UpdateGrowthAppearance) {
      return db.transaction(async (tx) => {
        const growth = (await lockGrowthProfiles(tx, [userId])).get(userId)
        if (growth?.accountStatus !== 'ACTIVE') throw new GrowthAccountUnavailable()
        const { authStatus, profile } = growth
        const tier = computeTier(authStatus, profile.totalExp)
        const grants = new Set((await grantsOf(tx, userId)).map(({ code }) => code))
        const changes: Partial<Pick<typeof profile, keyof typeof appearanceColumns>> = {}
        for (const [slot, column] of slots) {
          const code = input[slot]
          if (code === undefined) continue
          if (code !== null) {
            const item = COSMETIC_CATALOG.find(
              (entry) => entry.code === code && entry.slot === slot,
            )
            if (!item) throw new CosmeticError(422, 'INVALID_COSMETIC_CODE')
            const unlocked =
              item.unlockMode === 'TIER' ? tier >= item.requiredTier : grants.has(code)
            if (!unlocked) throw new CosmeticError(403, 'COSMETIC_NOT_UNLOCKED')
          }
          changes[column] = code
        }
        const [saved] = await tx
          .update(userGrowthProfiles)
          .set(changes)
          .where(eq(userGrowthProfiles.userId, userId))
          .returning(appearanceColumns)
        if (!saved) throw new Error('Growth appearance update returned no profile')
        return { ...saved, unlockedExtraCodes: [...grants] }
      })
    },
  }
}
