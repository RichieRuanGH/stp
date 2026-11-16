/**
 * The Zai calls the test console can make, as data. The console draws its forms from this list, and
 * the service builds a call from it and from nothing else: a path or field that is not here cannot
 * be sent, so this page is not a way to reach any other Zai endpoint.
 *
 * Sources: Zai's Postman collection (`channel/zai/`) and developer.hellozai.com, checked 2026-11-16.
 * Parameters are typed in by hand; nothing is filled in from an earlier answer.
 */

export interface Bi {
  readonly en: string;
  readonly zh: string;
}

export type FieldPlace = 'path' | 'query' | 'body';
export type FieldKind = 'text' | 'integer' | 'boolean' | 'select';

export interface PlaygroundField {
  readonly name: string;
  readonly place: FieldPlace;
  readonly kind: FieldKind;
  readonly label: Bi;
  readonly required: boolean;
  /** For `select`: the values that can be sent. */
  readonly options?: readonly string[];
  readonly placeholder?: string;
  readonly hint?: Bi;
}

export type PlaygroundGroup = 'prepare' | 'item' | 'payin' | 'payout' | 'refund' | 'lookup';

export interface PlaygroundOperation {
  readonly id: string;
  readonly group: PlaygroundGroup;
  readonly title: Bi;
  readonly summary: Bi;
  readonly method: 'GET' | 'POST' | 'PATCH';
  /** `core`, `platform`, or the pre-live NPP simulator. */
  readonly host: 'core' | 'platform' | 'npp-simulator';
  /** `{name}` marks a path field. */
  readonly path: string;
  readonly fields: readonly PlaygroundField[];
  /** True when the call changes something at Zai (pre-live only, but still a change). */
  readonly changes: boolean;
  readonly note?: Bi;
}

/** The pre-live NPP simulator. Pre-live only, so a fixed address is right. */
export const NPP_SIMULATOR_URL = 'https://int-npp-master.platforms.prelive.assemblypayments.com';

export const GROUP_TITLES: Readonly<Record<PlaygroundGroup, Bi>> = {
  prepare: { en: 'Prepare', zh: '准备' },
  item: { en: 'Create transaction', zh: '创建交易' },
  payin: { en: 'Pay-in', zh: 'Pay-in 入金' },
  payout: { en: 'Payout', zh: 'Payout 出金' },
  refund: { en: 'Refund and cancel', zh: '退款与取消' },
  lookup: { en: 'Look up', zh: '查询' },
};

const idField = (name: string, en: string, zh: string, hint?: Bi): PlaygroundField => ({
  name,
  place: 'path',
  kind: 'text',
  label: { en, zh },
  required: true,
  ...(hint ? { hint } : {}),
});

const text = (
  name: string,
  en: string,
  zh: string,
  required = false,
  extra: Partial<PlaygroundField> = {},
): PlaygroundField => ({
  name,
  place: 'body',
  kind: 'text',
  label: { en, zh },
  required,
  ...extra,
});

const cents = (
  name: string,
  en: string,
  zh: string,
  required = false,
  place: FieldPlace = 'body',
): PlaygroundField => ({
  name,
  place,
  kind: 'integer',
  label: { en, zh },
  required,
  hint: { en: 'In cents: 1000 is $10.00.', zh: '单位是分：1000 即 10.00 澳元。' },
});

const ITEM_ID = idField('id', 'Item ID', 'Item ID');
const WALLET_ID = idField('id', 'Wallet account ID', '钱包账户 ID');
const USER_ID = idField('id', 'User ID', '用户 ID');

export const OPERATIONS: readonly PlaygroundOperation[] = [
  // --- prepare -----------------------------------------------------------------------------------
  {
    id: 'verify-user',
    group: 'prepare',
    title: { en: 'Verify user (pre-live)', zh: '验证用户（仅 pre-live）' },
    summary: {
      en: 'Marks the user identity-verified so it can be paid.',
      zh: '把用户标记为身份已验证，之后才能收付款。',
    },
    method: 'PATCH',
    host: 'core',
    path: '/users/{id}',
    fields: [
      USER_ID,
      {
        name: 'type',
        place: 'query',
        kind: 'select',
        label: { en: 'Type', zh: '类型' },
        required: true,
        options: ['identity_verified'],
      },
    ],
    changes: true,
  },
  {
    id: 'create-bank-account',
    group: 'prepare',
    title: { en: 'Create bank account', zh: '创建银行账户' },
    summary: {
      en: 'A bank account of a user: where a payout goes, or what a payment is taken from.',
      zh: '用户的银行账户：出金的目的地，或付款时被扣款的账户。',
    },
    method: 'POST',
    host: 'core',
    path: '/bank_accounts',
    fields: [
      text('user_id', 'User ID', '用户 ID', true),
      text('bank_name', 'Bank name', '银行名称', true),
      text('account_name', 'Account name', '账户名', true),
      text('routing_number', 'BSB', 'BSB', true, { placeholder: '032000' }),
      text('account_number', 'Account number', '账号', true),
      {
        name: 'account_type',
        place: 'body',
        kind: 'select',
        label: { en: 'Account type', zh: '账户类型' },
        required: true,
        options: ['savings', 'checking'],
      },
      {
        name: 'holder_type',
        place: 'body',
        kind: 'select',
        label: { en: 'Holder type', zh: '持有人类型' },
        required: true,
        options: ['personal', 'business'],
      },
      text('country', 'Country', '国家', true, { placeholder: 'AUS' }),
      text('payout_currency', 'Payout currency', '出金币种', false, { placeholder: 'AUD' }),
    ],
    changes: true,
  },
  {
    id: 'set-disbursement-account',
    group: 'prepare',
    title: { en: 'Set user disbursement account', zh: '设置用户出金账户' },
    summary: {
      en: 'The bank account a payout of this user goes to by default.',
      zh: '该用户出金时默认打到哪个银行账户。',
    },
    method: 'PATCH',
    host: 'core',
    path: '/users/{id}/disbursement_account',
    fields: [USER_ID, text('account_id', 'Bank account ID', '银行账户 ID', true)],
    changes: true,
  },

  // --- create a transaction ------------------------------------------------------------------------
  {
    id: 'create-item',
    group: 'item',
    title: { en: 'Create item', zh: '创建 Item（交易）' },
    summary: {
      en: 'An item is a payment from a buyer to a seller. Create it, then pay it.',
      zh: 'Item 是买家向卖家的一笔付款。先创建，再付款。',
    },
    method: 'POST',
    host: 'core',
    path: '/items',
    fields: [
      text('id', 'Item ID (yours)', 'Item ID（自定）', true, {
        hint: {
          en: 'Unique, no "." or "/".',
          zh: '不可重复，不能含“.”或“/”。',
        },
      }),
      text('name', 'Name', '名称', true),
      cents('amount', 'Amount', '金额', true),
      {
        name: 'payment_type',
        place: 'body',
        kind: 'select',
        label: { en: 'Payment type', zh: '付款类型' },
        required: true,
        options: ['2'],
        hint: {
          en: '2 is Express, the only type Zai documents.',
          zh: '2 即 Express，Zai 文档只列了这一种。',
        },
      },
      text('buyer_id', 'Buyer user ID', '买家用户 ID', true),
      text('seller_id', 'Seller user ID', '卖家用户 ID', true),
      text('currency', 'Currency', '币种', false, { placeholder: 'AUD' }),
      text('description', 'Description', '描述'),
      text('fee_ids', 'Fee IDs', '手续费 ID', false, {
        hint: { en: 'Comma-separated.', zh: '逗号分隔。' },
      }),
    ],
    changes: true,
  },

  // --- pay-in --------------------------------------------------------------------------------------
  {
    id: 'make-payment',
    group: 'payin',
    title: { en: 'Pay an item', zh: 'Item 付款' },
    summary: {
      en: 'The buyer pays the item from a bank or card account that belongs to the buyer.',
      zh: '买家用自己名下的银行账户或银行卡为 Item 付款。',
    },
    method: 'PATCH',
    host: 'core',
    path: '/items/{id}/make_payment',
    fields: [
      ITEM_ID,
      text('account_id', 'Bank or card account ID', '银行或银行卡账户 ID', true, {
        hint: {
          en: 'The account ID, not the user ID.',
          zh: '是账户 ID，不是用户 ID。',
        },
      }),
      text('cvv', 'CVV (cards)', 'CVV（银行卡）'),
      text('ip_address', 'IP address (cards)', 'IP 地址（银行卡）'),
      text('device_id', 'Device ID (cards)', '设备 ID（银行卡）'),
    ],
    changes: true,
  },
  {
    id: 'npp-simulate',
    group: 'payin',
    title: { en: 'Simulate an NPP deposit', zh: '模拟 NPP 到账' },
    summary: {
      en: 'Pays into a virtual account as the bank would. Zai reconciles it shortly after and sends a webhook.',
      zh: '像银行一样向虚拟账户打一笔款。Zai 稍后对账并发 webhook。',
    },
    method: 'POST',
    host: 'npp-simulator',
    path: '/npp/receive-request',
    fields: [
      text('vaId', 'Virtual account (BSB + account number)', '虚拟账户（BSB 加账号）', true, {
        placeholder: '803320103534137',
        hint: {
          en: 'BSB and account number joined, no spaces or dash.',
          zh: 'BSB 和账号连在一起，不含空格和横线。',
        },
      }),
      { ...cents('amount', 'Amount', '金额', true), kind: 'integer' },
    ],
    changes: true,
    note: {
      en: 'Pre-live simulator, answers 202. The result shows up as a webhook, not in this answer.',
      zh: 'pre-live 模拟器，返回 202。结果以 webhook 的形式到达，不在这次返回里。',
    },
  },
  {
    id: 'wallet-deposit',
    group: 'payin',
    title: { en: 'Deposit into a wallet (legacy)', zh: '钱包充值（旧接口）' },
    summary: {
      en: 'Moves money from a bank or card account into a wallet.',
      zh: '把银行账户或银行卡里的钱充进钱包。',
    },
    method: 'POST',
    host: 'core',
    path: '/wallet_accounts/{id}/deposit',
    fields: [
      WALLET_ID,
      {
        ...text('account_id', 'Bank or card account ID', '银行或银行卡账户 ID', true),
        place: 'query',
      },
      cents('amount', 'Amount', '金额', true, 'query'),
    ],
    changes: true,
    note: {
      en: 'Only in Zai’s Postman collection, not on the developer site: treat the answer as the truth.',
      zh: '只在 Zai 的 Postman 集合里有，开发者网站上没有：以返回为准。',
    },
  },

  // --- payout --------------------------------------------------------------------------------------
  {
    id: 'withdraw',
    group: 'payout',
    title: { en: 'Withdraw from a wallet', zh: '钱包提现' },
    summary: {
      en: 'Pays money out of a wallet to a bank account (a disbursement).',
      zh: '把钱包里的钱付到银行账户（出金）。',
    },
    method: 'POST',
    host: 'core',
    path: '/wallet_accounts/{id}/withdraw',
    fields: [
      WALLET_ID,
      text('account_id', 'Bank account ID to pay to', '收款银行账户 ID', true),
      cents('amount', 'Amount', '金额', true),
      text('reference_id', 'Reference ID', '参考号', false, {
        hint: { en: 'Unique, no ".".', zh: '不可重复，不能含“.”。' },
      }),
      text('custom_descriptor', 'Descriptor', '附言'),
    ],
    changes: true,
    note: { en: 'Answers 201 with a disbursement.', zh: '成功时返回 201 和一条 disbursement。' },
  },

  // --- refund and cancel -----------------------------------------------------------------------------
  {
    id: 'refund',
    group: 'refund',
    title: { en: 'Refund an item', zh: 'Item 退款' },
    summary: {
      en: 'Leave the amount empty for a full refund.',
      zh: '金额留空即全额退款。',
    },
    method: 'PATCH',
    host: 'core',
    path: '/items/{id}/refund',
    fields: [
      ITEM_ID,
      cents('refund_amount', 'Refund amount', '退款金额'),
      text('refund_message', 'Reason', '原因'),
      text('account_id', 'Account to refund from', '从哪个账户退', false, {
        hint: { en: 'Must already exist at Zai.', zh: '必须已在 Zai 建好。' },
      }),
    ],
    changes: true,
    note: {
      en: 'A partial refund works only if Zai enabled it for the platform.',
      zh: '部分退款需要 Zai 为平台开通才能用。',
    },
  },
  {
    id: 'request-refund',
    group: 'refund',
    title: { en: 'Request a refund', zh: '申请退款' },
    summary: {
      en: 'The buyer asks for a refund; the seller then answers it.',
      zh: '买家申请退款，卖家再答复。',
    },
    method: 'PATCH',
    host: 'core',
    path: '/items/{id}/request_refund',
    fields: [
      ITEM_ID,
      cents('refund_amount', 'Refund amount', '退款金额', false, 'body'),
      text('refund_message', 'Reason', '原因'),
    ],
    changes: true,
  },
  {
    id: 'cancel-item',
    group: 'refund',
    title: { en: 'Cancel an item', zh: '取消 Item' },
    summary: { en: 'Cancels an item that has not been paid.', zh: '取消尚未付款的 Item。' },
    method: 'PATCH',
    host: 'core',
    path: '/items/{id}/cancel',
    fields: [ITEM_ID],
    changes: true,
  },

  // --- look up ---------------------------------------------------------------------------------------
  {
    id: 'show-item',
    group: 'lookup',
    title: { en: 'Show item', zh: '查看 Item' },
    summary: { en: 'The item and its state.', zh: 'Item 及其状态。' },
    method: 'GET',
    host: 'core',
    path: '/items/{id}',
    fields: [ITEM_ID],
    changes: false,
  },
  {
    id: 'item-status',
    group: 'lookup',
    title: { en: 'Show item status', zh: '查看 Item 状态' },
    summary: { en: 'Where the item is in its life.', zh: 'Item 当前走到哪一步。' },
    method: 'GET',
    host: 'core',
    path: '/items/{id}/status',
    fields: [ITEM_ID],
    changes: false,
  },
  {
    id: 'item-transactions',
    group: 'lookup',
    title: { en: 'List item transactions', zh: '列出 Item 的交易' },
    summary: { en: 'The transactions an item produced.', zh: '该 Item 产生的交易。' },
    method: 'GET',
    host: 'core',
    path: '/items/{id}/transactions',
    fields: [ITEM_ID],
    changes: false,
  },
  {
    id: 'show-transaction',
    group: 'lookup',
    title: { en: 'Show transaction', zh: '查看交易' },
    summary: { en: 'One transaction.', zh: '一笔交易。' },
    method: 'GET',
    host: 'core',
    path: '/transactions/{id}',
    fields: [idField('id', 'Transaction ID', '交易 ID')],
    changes: false,
  },
  {
    id: 'transaction-supplementary',
    group: 'lookup',
    title: { en: 'Transaction payer (supplementary data)', zh: '交易付款方（补充数据）' },
    summary: {
      en: 'Who paid a virtual-account deposit. BPAY has none.',
      zh: '虚拟账户入金的付款人。BPAY 没有。',
    },
    method: 'GET',
    host: 'platform',
    path: '/transactions/{id}/supplementary_data',
    fields: [idField('id', 'Transaction ID', '交易 ID')],
    changes: false,
  },
  {
    id: 'list-transactions',
    group: 'lookup',
    title: { en: 'List transactions', zh: '列出交易' },
    summary: { en: 'The latest transactions of the platform.', zh: '平台最近的交易。' },
    method: 'GET',
    host: 'core',
    path: '/transactions',
    fields: [
      {
        name: 'limit',
        place: 'query',
        kind: 'integer',
        label: { en: 'Limit', zh: '条数' },
        required: false,
      },
      {
        name: 'offset',
        place: 'query',
        kind: 'integer',
        label: { en: 'Offset', zh: '偏移' },
        required: false,
      },
    ],
    changes: false,
  },
  {
    id: 'show-wallet',
    group: 'lookup',
    title: { en: 'Show wallet account', zh: '查看钱包账户' },
    summary: { en: 'Balance and state of a wallet.', zh: '钱包的余额和状态。' },
    method: 'GET',
    host: 'core',
    path: '/wallet_accounts/{id}',
    fields: [WALLET_ID],
    changes: false,
  },
  {
    id: 'wallet-npp',
    group: 'lookup',
    title: { en: 'Show wallet NPP details', zh: '查看钱包 NPP 信息' },
    summary: { en: 'PayIDs of a wallet.', zh: '钱包的 PayID。' },
    method: 'GET',
    host: 'core',
    path: '/wallet_accounts/{id}/npp_details',
    fields: [WALLET_ID],
    changes: false,
  },
  {
    id: 'wallet-bpay',
    group: 'lookup',
    title: { en: 'Show wallet BPAY details', zh: '查看钱包 BPAY 信息' },
    summary: { en: 'Biller code and reference of a wallet.', zh: '钱包的 biller code 和参考号。' },
    method: 'GET',
    host: 'core',
    path: '/wallet_accounts/{id}/bpay_details',
    fields: [WALLET_ID],
    changes: false,
  },
  {
    id: 'user-wallets',
    group: 'lookup',
    title: { en: 'Show user wallet accounts', zh: '查看用户的钱包账户' },
    summary: { en: 'The wallets of a user.', zh: '用户名下的钱包。' },
    method: 'GET',
    host: 'core',
    path: '/users/{id}/wallet_accounts',
    fields: [USER_ID],
    changes: false,
  },
  {
    id: 'user-bank-accounts',
    group: 'lookup',
    title: { en: 'Show user bank accounts', zh: '查看用户的银行账户' },
    summary: { en: 'The bank accounts of a user.', zh: '用户名下的银行账户。' },
    method: 'GET',
    host: 'core',
    path: '/users/{id}/bank_accounts',
    fields: [USER_ID],
    changes: false,
  },
];

export function findOperation(id: string): PlaygroundOperation | undefined {
  return OPERATIONS.find((o) => o.id === id);
}
