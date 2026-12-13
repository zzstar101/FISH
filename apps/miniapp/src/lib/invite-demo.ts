import type {
  InvitationChannel,
  InviteAcceptResponse,
  InvitedBySummary,
  InviteRecordItem,
  InviteResolveResponse,
  InviteUserSummary,
  MyInviteRecordsResponse,
  MyInviteSummaryResponse,
} from '@fish/contracts/invitations/schema'

/** 演示构建（`TARO_APP_MOCK=1`）的邀请页 fixture；仅用于本地截图 / 真机演示，不参与真实接口。 */
const INVITER: InviteUserSummary = {
  id: 'usr_01jc000000e008000000001qg1',
  nickname: '阿哲',
  avatarUrl: null,
  authStatus: 'VERIFIED',
}

const INVITEE_CHEN: InviteUserSummary = {
  id: 'usr_01jc000000e008000000001qg2',
  nickname: '陈同学',
  avatarUrl: null,
  authStatus: 'VERIFIED',
}

const INVITEE_JIE: InviteUserSummary = {
  id: 'usr_01jc000000e008000000001qg3',
  nickname: '阿杰',
  avatarUrl: null,
  authStatus: 'UNVERIFIED',
}

const INVITEE_MAN: InviteUserSummary = {
  id: 'usr_01jc000000e008000000001qg4',
  nickname: '小满',
  avatarUrl: null,
  authStatus: 'VERIFIED',
}

export const DEMO_INVITE_CODE = 'K7M39QX2'

export const DEMO_INVITED_BY: InvitedBySummary = {
  id: 'inv_01jc000000e008000000001qg5',
  inviter: INVITER,
  channel: 'LINK',
  status: 'QUALIFIED',
  createdAt: '2026-12-12T06:20:00.000Z',
  qualifiedAt: '2026-12-12T06:30:00.000Z',
}

export const DEMO_INVITE_SUMMARY: MyInviteSummaryResponse = {
  canInvite: true,
  code: DEMO_INVITE_CODE,
  sharePath: `/pages/home/index?inv=${DEMO_INVITE_CODE}`,
  shareUrl: `https://fish.example.com/pc/login?inv=${DEMO_INVITE_CODE}`,
  stats: { totalCount: 12, qualifiedCount: 8 },
  invitedBy: null,
}

/** 演示「手动填邀请码」：初始没有引荐人，演示接受后 summary 会回填引荐人。 */
let demoBound = false

export function getDemoInviteSummary(): MyInviteSummaryResponse {
  return { ...DEMO_INVITE_SUMMARY, invitedBy: demoBound ? DEMO_INVITED_BY : null }
}

export const DEMO_INVITE_RECORDS: InviteRecordItem[] = [
  {
    id: 'inv_01jc000000e008000000001qg7',
    invitee: INVITEE_CHEN,
    channel: 'CODE',
    status: 'QUALIFIED',
    createdAt: '2026-12-12T06:20:00.000Z',
    qualifiedAt: '2026-12-12T06:30:00.000Z',
  },
  {
    id: 'inv_01jc000000e008000000001qg8',
    invitee: INVITEE_JIE,
    channel: 'LINK',
    status: 'BOUND',
    createdAt: '2026-12-11T11:06:00.000Z',
    qualifiedAt: null,
  },
  {
    id: 'inv_01jc000000e008000000001qg9',
    invitee: INVITEE_MAN,
    channel: 'CODE',
    status: 'QUALIFIED',
    createdAt: '2026-12-10T01:32:00.000Z',
    qualifiedAt: '2026-12-10T02:00:00.000Z',
  },
]

export function demoResolveInvite(code: string): InviteResolveResponse {
  return { code, inviter: INVITER }
}

export function demoInviteRecords(): MyInviteRecordsResponse {
  return { items: DEMO_INVITE_RECORDS, nextCursor: null }
}

export function demoAcceptInvite(channel: InvitationChannel = 'CODE'): InviteAcceptResponse {
  demoBound = true
  return {
    created: true,
    invitation: {
      id: 'inv_01jc000000e008000000001qg6',
      inviter: INVITER,
      channel,
      status: 'BOUND',
      createdAt: '2026-12-13T02:00:00.000Z',
      qualifiedAt: null,
    },
  }
}
