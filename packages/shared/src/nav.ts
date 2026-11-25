import { b, type Bilingual } from './i18n/types';

export type RoleKey = 'operator' | 'admin' | 'viewer';

/** The prototype's `st` field. `cur` = in current scope, `res` = reserved for later. */
export type NavScope = 'cur' | 'res';

/** Keys of the prototype's icon map (console-prototype.html:394-413). */
export type IconKey =
  | 'grid'
  | 'down'
  | 'alert'
  | 'up'
  | 'swap'
  | 'check'
  | 'user'
  | 'list'
  | 'plug'
  | 'file'
  | 'bug'
  | 'chart'
  | 'shield'
  | 'key'
  | 'users'
  | 'lock'
  | 'scroll'
  | 'cog'
  // Added for Manual entry: a pen, because the deposit is typed in by hand. Not in the prototype.
  | 'edit'
  // Added for History Events: a clock, because the page is the history. Not in the prototype.
  | 'clock';

export type NavItem = {
  readonly id: string;
  readonly route: string;
  readonly title: Bilingual;
  readonly icon: IconKey;
  readonly scope: NavScope;
  /**
   * Whether THIS SPRINT builds a real page. The prototype's `built` flag said yes for the
   * administration and channel pages, but it is v0.3 and predates the 2026-10-05 two-week
   * prototype decision; `CLAUDE.md` §12 item 6 lists those under "Not now" and wins on
   * scope. Items with `inSprint: false` render as `PlaceholderPage`.
   */
  readonly inSprint: boolean;
  /** Who sees this item in the rail. Drives the operator/admin view switch. */
  readonly roles: readonly RoleKey[];
  /** The prototype's prose permission line, shown by PlaceholderPage. */
  readonly perm: Bilingual | null;
  readonly purpose: Bilingual | null;
  readonly parts: readonly Bilingual[];
};

export type NavGroup = {
  readonly id: string;
  readonly title: Bilingual;
  readonly items: readonly NavItem[];
};

const ALL: readonly RoleKey[] = ['operator', 'admin', 'viewer'];
const ADMIN: readonly RoleKey[] = ['admin'];
const OPS: readonly RoleKey[] = ['operator', 'admin'];

export const NAV: readonly NavGroup[] = [
  {
    id: 'monitor',
    title: b('Monitor', '监控'),
    items: [
      {
        id: 'overview',
        route: '/overview',
        title: b('Overview', '总览'),
        icon: 'grid',
        scope: 'res',
        inSprint: false,
        roles: ALL,
        perm: b('All roles', '所有角色'),
        purpose: b(
          'Daily operating picture across all money movements.',
          '所有资金流转的每日运营概况。',
        ),
        parts: [
          b(
            'Volume and value by channel and asset, today and 7 days',
            '按渠道和资产统计笔数与金额（今日和近 7 天）',
          ),
          b(
            'Items needing action (Waiting Confirm, approvals, adaptor errors)',
            '待处理事项（Waiting Confirm、待审批、解析错误）',
          ),
          b(
            'Channel health: last webhook received per source',
            '渠道健康度：每个来源最近一次收到 webhook 的时间',
          ),
          b('RooRoo API success rate', 'RooRoo API 成功率'),
        ],
      },
    ],
  },
  {
    id: 'txn',
    title: b('Transactions', '交易'),
    items: [
      {
        // NEW. No prototype page: CLAUDE.md §12 items 1 and 4 require it. Copy written
        // for this phase, in both languages, per spec §8.1.
        id: 'manual',
        route: '/deposits/manual',
        title: b('Deposit manual entry', '入金手工录入'),
        icon: 'edit',
        scope: 'cur',
        inSprint: true,
        roles: OPS,
        perm: b('Operator, admin', 'operator、admin'),
        purpose: b(
          'Enter a fiat or crypto deposit by hand. It follows the normal pipeline.',
          '手工录入一笔法币或加密入金，之后走正常处理流程。',
        ),
        parts: [],
      },
      {
        id: 'deposits',
        route: '/deposits',
        title: b('Deposit transactions', '入金交易'),
        icon: 'down',
        scope: 'cur',
        inSprint: true,
        roles: ALL,
        perm: b(
          'View: all roles. Actions: operator, admin',
          '查看：所有角色。操作：operator、admin',
        ),
        purpose: null,
        parts: [],
      },
      {
        id: 'waiting',
        route: '/deposits/waiting',
        title: b('Waiting Confirm', '待确认'),
        icon: 'alert',
        scope: 'cur',
        inSprint: true,
        roles: ALL,
        perm: b(
          'View: all roles. Actions: operator, admin',
          '查看：所有角色。操作：operator、admin',
        ),
        purpose: b(
          'Work queue for deposits that stopped before Done. Each row shows why, and the action that resolves it.',
          '未到 Done 的入金工作队列。每行显示原因和对应的处理动作。',
        ),
        parts: [],
      },
      {
        id: 'wd-manual',
        route: '/withdrawals/manual',
        title: b('Withdrawal manual entry', '出金手工录入'),
        icon: 'edit',
        scope: 'cur',
        inSprint: true,
        roles: OPS,
        perm: b('Operator, admin', 'operator、admin'),
        purpose: b(
          'Enter a withdrawal by hand. The customer is debited on RooRooEx after a live balance check.',
          '手工录入一笔出金。实时核对余额后，从 RooRooEx 上的客户账户扣款。',
        ),
        parts: [
          b('Customer, currency and amount', '客户、币种和金额'),
          b(
            'Live balance, reserved amount and withdrawable amount',
            '实时余额、占用金额和可提金额',
          ),
          b('One operator per customer at a time', '同一客户同一时刻只有一人录入'),
        ],
      },
      {
        id: 'wd-tx',
        route: '/withdrawals',
        title: b('Withdrawal transactions', '出金交易'),
        icon: 'up',
        scope: 'cur',
        inSprint: true,
        roles: ALL,
        perm: b(
          'View: all roles. Actions: operator, admin',
          '查看：所有角色。操作：operator、admin',
        ),
        purpose: b(
          'Withdrawals entered by hand, with their status, history and RooRooEx calls. Unconfirmed ones are closed here.',
          '手工录入的出金，含状态、历史和 RooRooEx 调用。结果未确认的在这里结案。',
        ),
        parts: [
          b('Withdrawal list and detail', '出金列表和详情'),
          b('Resolve a withdrawal that needs review', '对待核实的出金结案'),
        ],
      },
    ],
  },
  {
    id: 'fx',
    title: b('Exchange', '兑换'),
    items: [
      {
        id: 'fx-orders',
        route: '/exchange/orders',
        title: b('Exchange orders', '兑换订单'),
        icon: 'swap',
        scope: 'res',
        inSprint: false,
        roles: ALL,
        perm: b('To be designed', '待设计'),
        purpose: b(
          'Fiat to crypto and crypto to fiat conversions executed by the platform.',
          '平台执行的法币与加密货币互换。',
        ),
        parts: [
          b('Order list and fills', '订单列表和成交'),
          b('Settlement status per leg', '每条腿的结算状态'),
        ],
      },
      {
        id: 'fx-rates',
        route: '/exchange/rates',
        title: b('Rates and liquidity', '汇率与流动性'),
        icon: 'chart',
        scope: 'res',
        inSprint: false,
        roles: ALL,
        perm: b('To be designed', '待设计'),
        purpose: b(
          'Quote sources and liquidity providers (possible future FIX gateway).',
          '报价来源和流动性提供方（未来可能接入 FIX 网关）。',
        ),
        parts: [b('Rate sources', '汇率来源'), b('Provider connection status', '提供方连接状态')],
      },
    ],
  },
  {
    id: 'cus',
    title: b('Customers', '客户'),
    items: [
      {
        id: 'customers',
        route: '/customers',
        title: b('Customers', '客户'),
        icon: 'user',
        scope: 'cur',
        inSprint: true,
        roles: ALL,
        perm: b(
          'View: all roles. Create or edit: operator (needs approval). Disable: operator, immediate',
          '查看：所有角色。新建或修改：operator（需审批）。停用：operator，立即生效',
        ),
        purpose: b(
          'Customer book owned by the middleware, linked to the RooRoo user id.',
          '由中间件维护的客户库，关联 RooRoo 用户 ID。',
        ),
        parts: [],
      },
      {
        id: 'whitelist',
        route: '/customers/whitelist',
        title: b('Whitelist', '白名单'),
        icon: 'list',
        scope: 'cur',
        inSprint: true,
        roles: ALL,
        perm: b(
          'View: all roles. Add or change: operator (needs approval). Disable: immediate',
          '查看：所有角色。新增或修改：operator（需审批）。停用：立即生效',
        ),
        purpose: b(
          'The wide whitelist used for customer matching: bank accounts and crypto addresses.',
          '用于客户匹配的宽表白名单：银行账户和加密地址。',
        ),
        parts: [],
      },
      {
        id: 'history-events',
        route: '/customers/history-events',
        title: b('History Events', '历史事件'),
        icon: 'clock',
        scope: 'cur',
        inSprint: true,
        roles: ALL,
        perm: b('View: all roles', '查看：所有角色'),
        purpose: b(
          "Deposits and withdrawals recorded on Integral for our customers' accounts.",
          'Integral 上记录的我方客户账户入金与出金事件。',
        ),
        parts: [],
      },
    ],
  },
  {
    id: 'apr',
    title: b('Approvals', '审批'),
    items: [
      {
        id: 'approvals',
        route: '/approvals',
        title: b('Approval queue', '审批队列'),
        icon: 'check',
        scope: 'cur',
        inSprint: true,
        roles: OPS,
        perm: b(
          'Approve: a second operator or admin, never the maker',
          '审批人：另一位 operator 或 admin，不能是发起人',
        ),
        purpose: b(
          'Maker-checker queue. Every request shows a before and after view and who asked.',
          '双人复核队列。每条请求显示修改前后对比和发起人。',
        ),
        parts: [
          b(
            'Pending requests by type: whitelist, customer, manual confirm, assign customer, user and role changes',
            '按类型列出待审批：白名单、客户、手工确认、指定客户、用户和角色变更',
          ),
          b('Approve or reject with comment', '批准或驳回并填写意见'),
          b('My requests and history', '我发起的请求和历史'),
          b('User and role requests visible to admins only', '用户和角色类请求仅 admin 可见'),
        ],
      },
    ],
  },
  {
    id: 'chn',
    title: b('Channels', '渠道'),
    items: [
      {
        id: 'channels',
        route: '/channels',
        title: b('Channels and sources', '渠道与来源'),
        icon: 'plug',
        scope: 'cur',
        inSprint: false,
        roles: ALL,
        perm: b('View: all roles. Edit: admin', '查看：所有角色。修改：admin'),
        purpose: b(
          'BCB Group, CApay, Fireblocks and future channels, with their source addresses.',
          'BCB Group、CApay、Fireblocks 及后续渠道，以及它们的来源地址。',
        ),
        parts: [
          b('Channel list with last webhook time', '渠道列表和最近 webhook 时间'),
          b('Source addresses per channel', '每个渠道的来源地址'),
          b('Adaptor version per channel', '每个渠道的 Adaptor 版本'),
        ],
      },
      {
        id: 'raw',
        route: '/channels/raw',
        title: b('Raw messages', '原始报文'),
        icon: 'file',
        scope: 'cur',
        inSprint: false,
        roles: OPS,
        perm: b(
          'View: operator, admin (logged as sensitive view)',
          '查看：operator、admin（记为敏感查看）',
        ),
        purpose: b(
          'The original webhook payloads as received, for tracing.',
          '原样保存的 webhook 报文，用于追溯。',
        ),
        parts: [
          b('Search by source and event id', '按来源和事件 ID 搜索'),
          b('Payload viewer', '报文查看器'),
          b('Link to the deposit created from it', '跳转到由它生成的入金'),
        ],
      },
      {
        id: 'adaptor-err',
        route: '/channels/adaptor-errors',
        title: b('Adaptor errors', '解析错误'),
        icon: 'bug',
        scope: 'cur',
        inSprint: false,
        roles: OPS,
        perm: b('View: operator, admin', '查看：operator、admin'),
        purpose: b(
          'Webhooks the adaptor could not parse into the unified deposit message.',
          'Adaptor 无法转换成统一入金报文的 webhook。',
        ),
        parts: [
          b('Error list with channel and reason', '错误列表、渠道和原因'),
          b('Raw payload', '原始报文'),
          b('Mark as reviewed', '标记为已查看'),
        ],
      },
    ],
  },
  {
    id: 'zai',
    title: b('Zai management', 'Zai 管理'),
    items: [
      {
        id: 'zai-config',
        route: '/zai/config',
        title: b('Zai configuration', 'Zai 配置'),
        icon: 'cog',
        scope: 'cur',
        inSprint: true,
        roles: ADMIN,
        perm: b(
          'Admin only. Never shows the client id, client secret, scope or the webhook key',
          '仅 admin。从不显示 client id、client secret、scope 和 webhook 密钥',
        ),
        purpose: b(
          'The credentials the platform uses to call Zai: a list they are added to, one in use at a time.',
          '平台调用 Zai 所用的凭证：添加到列表，同一时间启用一条。',
        ),
        parts: [],
      },
      {
        id: 'zai-users',
        route: '/zai/users',
        title: b('Zai users', 'Zai 用户管理'),
        icon: 'users',
        scope: 'cur',
        inSprint: true,
        roles: ADMIN,
        perm: b(
          'Admin only. Creating or linking a Zai user, refreshing it and unlinking it are all audited',
          '仅 admin。创建或关联 Zai 用户、刷新和解除关联都会进审计',
        ),
        purpose: b(
          'Which Zai user belongs to which of our customers: create one, or link one that already exists on Zai. Shows its verification state and hold.',
          '我们的客户对应 Zai 上的哪个用户：新建，或关联 Zai 上已有的用户。显示验证状态和冻结。',
        ),
        parts: [],
      },
      {
        id: 'zai-accounts',
        route: '/zai/accounts',
        title: b('Zai accounts', 'Zai 账户配置'),
        icon: 'list',
        scope: 'cur',
        inSprint: true,
        roles: ADMIN,
        perm: b(
          'Admin only. The BSB, account number and BPAY reference are shown only for a user Zai has approved',
          '仅 admin。只有 Zai 已批准（approved）的用户才显示 BSB、账号和 BPAY 参考号',
        ),
        purpose: b(
          'Where each customer pays in: the virtual account (BSB and account number) and the BPAY reference of its Zai wallet. Create the virtual account here.',
          '每个客户往哪里付款：其 Zai 钱包的虚拟账户（BSB 和账号）以及 BPAY 参考号。虚拟账户在这里创建。',
        ),
        parts: [],
      },
      {
        id: 'zai-playground',
        route: '/zai/playground',
        title: b('Zai API test console', 'Zai API 测试台'),
        icon: 'bug',
        scope: 'cur',
        inSprint: true,
        roles: ADMIN,
        perm: b(
          'Admin only. Works only with a pre-live credential; sends nothing in production. Nothing is saved',
          '仅 admin。只能用于 pre-live 凭证，生产环境什么都不发送。不保存任何内容',
        ),
        purpose: b(
          'A developer tool: send the common Zai calls (create item, pay-in, payout, refund) by hand and read Zai’s own answer. Removable on its own.',
          '开发用工具：手动发送常用的 Zai 接口（创建交易、入金、出金、退款），查看 Zai 的原始返回。可单独移除。',
        ),
        parts: [],
      },
    ],
  },
  {
    id: 'rep',
    title: b('Reports', '报表'),
    items: [
      {
        id: 'recon',
        route: '/reports/reconciliation',
        title: b('Reconciliation', '对账'),
        icon: 'chart',
        scope: 'res',
        inSprint: false,
        roles: ALL,
        perm: b('To be designed', '待设计'),
        purpose: b('Channel statements against credited deposits.', '渠道对账单与已入账入金核对。'),
        parts: [
          b('Daily reconciliation by channel', '按渠道每日对账'),
          b('Breaks list', '差异清单'),
        ],
      },
      {
        id: 'exports',
        route: '/reports/exports',
        title: b('Exports', '导出'),
        icon: 'file',
        scope: 'res',
        inSprint: false,
        roles: ALL,
        perm: b('To be designed', '待设计'),
        purpose: b('Scheduled and on-demand data exports.', '定时和按需数据导出。'),
        parts: [b('CSV and XLSX exports', 'CSV 和 XLSX 导出'), b('Schedules', '定时任务')],
      },
    ],
  },
  {
    id: 'risk',
    title: b('Risk and compliance', '风控与合规'),
    items: [
      {
        id: 'risk',
        route: '/risk',
        title: b('Risk view', '风控视图'),
        icon: 'shield',
        scope: 'res',
        inSprint: false,
        roles: ALL,
        perm: b('risk_viewer (parked)', 'risk_viewer（暂缓）'),
        purpose: b(
          'Read-only access for the risk team. Parked until the risk access design is done.',
          '风控团队只读访问。风控访问方案确定前暂缓。',
        ),
        parts: [
          b('Read-only transaction and audit views', '只读的交易和审计视图'),
          b('Risk review flags', '风控复核标记'),
        ],
      },
    ],
  },
  {
    id: 'adm',
    title: b('Administration', '系统管理'),
    items: [
      {
        id: 'users',
        route: '/admin/users',
        title: b('Users', '用户'),
        icon: 'users',
        scope: 'cur',
        inSprint: true,
        roles: ADMIN,
        perm: b(
          'Admin. Create, re-enable, reset login: needs a second admin',
          'admin。新建、重新启用、重置登录：需第二位 admin 审批',
        ),
        purpose: b(
          'Internal staff accounts: SSO and local (password + TOTP).',
          '内部员工账号：SSO 和本地账号（密码 + TOTP）。',
        ),
        parts: [
          b('User list with login method and last login', '用户列表、登录方式和最近登录'),
          b('Create, disable, re-enable', '新建、停用、重新启用'),
          b('Reset password or TOTP (needs approval)', '重置密码或 TOTP（需审批）'),
          b('Active sessions', '在线会话'),
        ],
      },
      {
        id: 'roles',
        route: '/admin/roles',
        title: b('Roles and permissions', '角色与权限'),
        icon: 'key',
        scope: 'cur',
        inSprint: true,
        roles: ADMIN,
        perm: b('Admin. Granting roles needs a second admin', 'admin。授予角色需第二位 admin 审批'),
        purpose: b(
          'Built-in roles admin, operator, viewer, plus custom roles.',
          '内置角色 admin、operator、viewer，以及自定义角色。',
        ),
        parts: [
          b('Role list', '角色列表'),
          b('Permission matrix editor', '权限矩阵编辑'),
          b('Assign roles to users (needs approval)', '给用户分配角色（需审批）'),
        ],
      },
      {
        id: 'policy',
        route: '/admin/access-policy',
        title: b('Access policy', '访问策略'),
        icon: 'lock',
        scope: 'cur',
        inSprint: true,
        roles: ADMIN,
        perm: b('Admin only', '仅 admin'),
        purpose: b('Session and access settings.', '会话和访问设置。'),
        parts: [
          b('Idle timeout and max session length', '空闲超时和最长会话时长'),
          b('Single session per user', '单用户单会话'),
          b('IP or VPN allowlist', 'IP 或 VPN 白名单'),
          b('Change history', '变更历史'),
        ],
      },
      {
        id: 'secrets',
        route: '/admin/secrets',
        title: b('Secret registry', '密钥登记'),
        icon: 'cog',
        scope: 'cur',
        inSprint: false,
        roles: ADMIN,
        perm: b('Admin only. Never shows secret values', '仅 admin。从不显示密钥内容'),
        purpose: b(
          'Where each API key and webhook secret lives, who owns it, and when it rotates.',
          '每个 API key 和 webhook 密钥的存放位置、负责人和轮换时间。',
        ),
        parts: [
          b('Registry list with location and owner', '登记列表、位置和负责人'),
          b('Rotation due dates and reminders', '轮换到期日和提醒'),
          b('Mark rotated', '标记已轮换'),
        ],
      },
      {
        id: 'rooroo',
        route: '/admin/rooroo',
        title: b('RooRooEx connection', 'RooRooEx 连接'),
        icon: 'plug',
        scope: 'cur',
        inSprint: true,
        roles: ADMIN,
        perm: b(
          'Admin only. Never shows the password or the authenticator seed',
          '仅 admin。从不显示密码和验证器密钥',
        ),
        purpose: b(
          'The broker account and authenticator that credit customers on RooRooEx (Integral).',
          '在 RooRooEx（Integral）上给客户上分所用的 broker 账号和验证器。',
        ),
        parts: [
          b('Base URL, login organisation and user', '地址、登录组织和用户'),
          b('Password and authenticator seed, stored encrypted', '密码和验证器密钥，加密保存'),
          b('Switch the connection on or off', '启用或停用该连接'),
        ],
      },
      {
        id: 'risk-settings',
        route: '/admin/risk',
        title: b('Risk review settings', '风控审核设置'),
        icon: 'lock',
        scope: 'cur',
        inSprint: true,
        roles: ADMIN,
        perm: b(
          'Needs risk review permission to read, and to manage it to change',
          '需要风控审核查看权限才能阅读，需要管理权限才能修改',
        ),
        purpose: b(
          'How long the external risk party has to answer, and what can be done when it does not.',
          '外部风控方的应答时限，以及它没有答复时可以怎么办。',
        ),
        parts: [
          b('Answer time for deposits and withdrawals', '入金和出金的应答时限'),
          b('Allow re-review', '是否允许复审'),
          b('Timeouts needed before a local release', '本地放行前所需的超时次数'),
        ],
      },
      {
        id: 'audit',
        route: '/admin/audit',
        title: b('Audit log', '审计日志'),
        icon: 'scroll',
        scope: 'cur',
        inSprint: false,
        roles: ADMIN,
        perm: b('Admin, viewer with audit permission', 'admin，及有审计权限的 viewer'),
        purpose: b(
          'Tamper-evident record of logins, data changes, sensitive views and system calls.',
          '防篡改记录：登录、数据变更、敏感查看和系统调用。',
        ),
        parts: [
          b('Filter by actor, action, object, time', '按操作人、动作、对象、时间筛选'),
          b('Before and after diff', '修改前后对比'),
          b('Hash chain verification status', '哈希链校验状态'),
          b('Export for auditors', '导出给审计'),
        ],
      },
    ],
  },
];

export const NAV_ITEMS: readonly NavItem[] = NAV.flatMap((g) => g.items);

export function navItemByRoute(route: string): NavItem | undefined {
  return NAV_ITEMS.find((i) => i.route === route);
}
