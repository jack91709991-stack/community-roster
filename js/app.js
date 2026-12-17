/**
 * 自治会員名簿管理システム - メインアプリケーションロジック
 */

// アプリケーション状態管理
const state = {
  members: [],
  applications: [],
  currentTab: 'tab-members',
  currentFeeBan: '1班',
  desktopViewMode: 'table', // 'table' or 'cards'
  appFilter: 'pending', // 'pending' or 'all'
  searchKeyword: '',
  memberSortOrder: 'ban_id', // 'ban_id' (班、会員ID順) or 'id' (会員ID順)
  filters: {
    block: 'all',
    ban: 'all',
    role: 'all',
    ban_leader: 'all',
    fee: 'all',
    circulation: 'all',
    status: 'all'
  },
  editingBlocks: null,
  editingRoles: null,
  circulationConfig: typeof getCirculationConfig === 'function' ? getCirculationConfig() : {},
  convenienceConfig: typeof getConvenienceConfig === 'function' ? getConvenienceConfig() : {},
  activeMember: null,
  activeApp: null,
  isSheetSynced: false,
  audioCtx: null
};

// サービスワーカー登録
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('service-worker.js')
      .then(reg => console.log('Service Worker registered:', reg.scope))
      .catch(err => console.warn('Service Worker registration skipped or failed:', err));
  });
}

// 効果音再生
function playTone(type) {
  try {
    if (!state.audioCtx) {
      state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (state.audioCtx.state === 'suspended') {
      state.audioCtx.resume();
    }
    const ctx = state.audioCtx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    const now = ctx.currentTime;

    if (type === 'success') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, now); // A5
      gain.gain.setValueAtTime(0.2, now);
      gain.gain.exponentialRampToValueAtTime(0.01, now + 0.15);
      osc.start(now);
      osc.stop(now + 0.15);
    } else if (type === 'toggle') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(659, now); // E5
      gain.gain.setValueAtTime(0.15, now);
      gain.gain.exponentialRampToValueAtTime(0.01, now + 0.1);
      osc.start(now);
      osc.stop(now + 0.1);
    } else if (type === 'delete') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(220, now);
      gain.gain.setValueAtTime(0.2, now);
      gain.gain.linearRampToValueAtTime(0.01, now + 0.25);
      osc.start(now);
      osc.stop(now + 0.25);
    }
  } catch (e) {
    // Web Audio unsupported or blocked
  }
}

// トースト通知の表示
function showToast(message, icon = 'ℹ️') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.innerHTML = `<span>${icon}</span><span>${message}</span>`;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, 2500);
}

// 同期ステータスバッジの更新
function updateSyncStatus(status, text) {
  const indicator = document.getElementById('sync-indicator');
  const textElem = document.getElementById('sync-status-text');
  if (!indicator || !textElem) return;

  indicator.className = `sync-indicator ${status}`;
  textElem.textContent = text || (status === 'online' ? '接続中' : status === 'syncing' ? '同期待ち' : status === 'offline' ? 'オフライン' : 'ローカル');
}

// スプレッドシートから読み込んだ基本設定（自治会名・ブロック・役職）を適用
function applyBasicSettings(settings) {
  if (!settings) return;
  console.log('[CommunityRoster] applyBasicSettings received:', settings);
  try {
    if (settings.communityName) {
      api.setCommunityName(settings.communityName);
    }
    if (settings.blocks && Array.isArray(settings.blocks) && settings.blocks.length > 0) {
      api.setLocalBlocks(settings.blocks);
    }
    if (settings.roles && Array.isArray(settings.roles) && settings.roles.length > 0) {
      api.setLocalRoles(settings.roles);
    }
    if (settings.circulationConfig && typeof settings.circulationConfig === 'object') {
      api.setLocalCirculationConfig(settings.circulationConfig);
      state.circulationConfig = settings.circulationConfig;
    }
    if (settings.convenienceConfig && typeof settings.convenienceConfig === 'object') {
      api.setLocalConvenienceConfig(settings.convenienceConfig);
      state.convenienceConfig = settings.convenienceConfig;
    }
    state.editingBlocks = null;
    state.editingRoles = null;
    populateBlockAndBanDropdowns();
    populateRoleDropdowns();
    updateCommunityTitleDisplay();
    renderBlockSettings();
    renderRoleSettings();
    renderCirculationSettings();
    renderConvenienceSettings();
    console.log('[CommunityRoster] 基本設定を正常に反映しました');
  } catch (err) {
    console.error('[CommunityRoster] applyBasicSettings error:', err);
  }
}

// =============================================================================
// 初期化 & イベント登録
// =============================================================================
document.addEventListener('DOMContentLoaded', async () => {
  initDropdownOptions();
  initEventListeners();
  setMemberViewMode('table');

  // 絞り込み条件（ブロック・班など）の開閉状態を復元（PCはデフォルト開、モバイルはデフォルト閉）
  const savedFilterOpen = localStorage.getItem('community_roster_filter_open');
  if (savedFilterOpen !== null) {
    toggleFilterPills(savedFilterOpen === '1');
  } else {
    toggleFilterPills(window.innerWidth >= 768);
  }

  initAuthFeature();
  updateAuthUI();
  updateCommunityTitleDisplay();
  renderBlockSettings();
  renderRoleSettings();
  renderCirculationSettings();

  const gasUrl = api.getGasUrl();
  const passcode = api.getPasscode();

  if (gasUrl) {
    updateSyncStatus('syncing', 'スプレッドシートと同期中...');
    if (passcode) {
      // 既に認証済みの場合: 全データをロード
      await loadData();
    } else {
      // 未認証の場合: スプレッドシートとの同期・疎通確認を行い、基本設定のみ反映（名簿は非表示）
      const pingRes = await api.testGasConnection(gasUrl);
      if (pingRes.success) {
        state.isSheetSynced = true;
        if (pingRes.settings) {
          applyBasicSettings(pingRes.settings);
        }
        state.members = [];
        state.applications = [];
        renderAllViews();
        updateSyncStatus('online', '同期完了');
        updateAuthUI();
      } else {
        state.isSheetSynced = false;
        updateSyncStatus('offline', '接続エラー');
        updateAuthUI();
      }
    }
  } else {
    // GAS URL未設定の場合: ローカルモード（未認証ボタンは非表示）
    await loadData();
    updateSyncStatus('local', 'ローカルモード（GAS未設定）');
    updateAuthUI();
  }
});

// 名簿の表示モード切り替え（カード / テーブル）
function setMemberViewMode(mode) {
  state.desktopViewMode = mode || 'table';
  const btnCards = document.getElementById('btn-view-cards');
  const btnTable = document.getElementById('btn-view-table');
  const cardsList = document.getElementById('member-cards-list');
  const tableCont = document.getElementById('member-table-container');

  if (!btnCards || !btnTable || !cardsList || !tableCont) return;

  if (state.desktopViewMode === 'cards') {
    btnCards.classList.add('primary');
    btnTable.classList.remove('primary');
    cardsList.style.setProperty('display', 'flex', 'important');
    tableCont.style.setProperty('display', 'none', 'important');
  } else {
    // デフォルト: table
    btnTable.classList.add('primary');
    btnCards.classList.remove('primary');
    cardsList.style.setProperty('display', 'none', 'important');
    tableCont.style.setProperty('display', 'block', 'important');
  }
}

// セレクトボックスのオプション初期設定
function initDropdownOptions() {
  populateBlockAndBanDropdowns();
  populateRoleDropdowns();
}

// 役職の各セレクトボックスを動的再生成
function populateRoleDropdowns() {
  syncRoleList();
  const filterRole = document.getElementById('filter-role');
  const modalRole = document.getElementById('m-role');
  const approveRole = document.getElementById('approve-role');

  const currentFilterRole = state.filters.role || 'all';

  if (filterRole) {
    let roleHtml = '<option value="all">役員: すべて</option>';
    ROLE_LIST.forEach(role => {
      roleHtml += `<option value="${escapeHtml(role)}" ${currentFilterRole === role ? 'selected' : ''}>役員: ${escapeHtml(role)}</option>`;
    });
    filterRole.innerHTML = roleHtml;
    if (currentFilterRole !== 'all' && !ROLE_LIST.includes(currentFilterRole)) {
      state.filters.role = 'all';
      filterRole.value = 'all';
    }
  }

  if (modalRole) {
    const prev = modalRole.value;
    let roleHtml = '';
    ROLE_LIST.forEach(role => {
      roleHtml += `<option value="${escapeHtml(role)}">${escapeHtml(role)}</option>`;
    });
    modalRole.innerHTML = roleHtml;
    if (prev && ROLE_LIST.includes(prev)) modalRole.value = prev;
  }

  if (approveRole) {
    const prev = approveRole.value;
    let roleHtml = '';
    ROLE_LIST.forEach(role => {
      roleHtml += `<option value="${escapeHtml(role)}">${escapeHtml(role)}</option>`;
    });
    approveRole.innerHTML = roleHtml;
    if (prev && ROLE_LIST.includes(prev)) {
      approveRole.value = prev;
    } else if (ROLE_LIST.length > 0) {
      approveRole.value = ROLE_LIST[0];
    }
  }
}

// ブロック・班の各セレクトボックスを動的再生成
function populateBlockAndBanDropdowns() {
  const blockConfig = getBlockConfig();
  syncBanListFromBlocks();

  // 1. ブロックフィルター (<select id="filter-block">)
  const filterBlock = document.getElementById('filter-block');
  if (filterBlock) {
    const currentVal = state.filters.block || 'all';
    let html = '<option value="all">ブロック: すべて</option>';
    blockConfig.forEach(b => {
      html += `<option value="${escapeHtml(b.name)}" ${currentVal === b.name ? 'selected' : ''}>${escapeHtml(b.name)}</option>`;
    });
    filterBlock.innerHTML = html;
  }

  // 2. 班フィルター (<select id="filter-ban">)
  updateFilterBanDropdown();

  // 3. モーダル・集金等の班セレクト (<select id="m-ban">, <select id="approve-ban">, <select id="fee-ban-select">)
  const modalBan = document.getElementById('m-ban');
  const approveBan = document.getElementById('approve-ban');
  const feeBanSelect = document.getElementById('fee-ban-select');

  let groupedBanOptions = '';
  blockConfig.forEach(b => {
    if (b.bans && b.bans.length > 0) {
      groupedBanOptions += `<optgroup label="${escapeHtml(b.name)}">`;
      b.bans.forEach(ban => {
        groupedBanOptions += `<option value="${escapeHtml(ban)}">${escapeHtml(ban)}</option>`;
      });
      groupedBanOptions += `</optgroup>`;
    }
  });

  if (modalBan) {
    const prev = modalBan.value;
    modalBan.innerHTML = groupedBanOptions;
    if (prev && BAN_LIST.includes(prev)) modalBan.value = prev;
  }
  if (approveBan) {
    const prev = approveBan.value;
    approveBan.innerHTML = groupedBanOptions;
    if (prev && BAN_LIST.includes(prev)) approveBan.value = prev;
  }
  if (feeBanSelect) {
    const prev = feeBanSelect.value;
    feeBanSelect.innerHTML = groupedBanOptions;
    if (prev && BAN_LIST.includes(prev)) {
      feeBanSelect.value = prev;
    } else if (BAN_LIST.length > 0) {
      feeBanSelect.value = BAN_LIST[0];
      state.currentFeeBan = BAN_LIST[0];
    }
  }
}

// 班フィルタードロップダウンの更新（選択中ブロックに応じた連動）
function updateFilterBanDropdown() {
  const filterBan = document.getElementById('filter-ban');
  if (!filterBan) return;

  const blockConfig = getBlockConfig();
  const selectedBlock = state.filters.block || 'all';
  const currentBan = state.filters.ban || 'all';

  let html = '<option value="all">班: すべて</option>';

  if (selectedBlock === 'all') {
    blockConfig.forEach(b => {
      if (b.bans && b.bans.length > 0) {
        html += `<optgroup label="${escapeHtml(b.name)}">`;
        b.bans.forEach(ban => {
          html += `<option value="${escapeHtml(ban)}" ${currentBan === ban ? 'selected' : ''}>${escapeHtml(ban)}</option>`;
        });
        html += `</optgroup>`;
      }
    });
  } else {
    const targetBlock = blockConfig.find(b => b.name === selectedBlock);
    if (targetBlock && targetBlock.bans) {
      targetBlock.bans.forEach(ban => {
        html += `<option value="${escapeHtml(ban)}" ${currentBan === ban ? 'selected' : ''}>${escapeHtml(ban)}</option>`;
      });
    }
  }

  filterBan.innerHTML = html;

  // 選択されていた班が存在しない場合は 'all' にリセット
  if (currentBan !== 'all' && !filterBan.querySelector(`option[value="${currentBan}"]`)) {
    state.filters.ban = 'all';
    filterBan.value = 'all';
  } else {
    filterBan.value = currentBan;
  }
}

// 自治会名ヘッダー更新
function updateCommunityTitleDisplay() {
  const name = api.getCommunityName();
  const titleEl = document.getElementById('display-community-name');
  const printTitleEl = document.getElementById('print-community-title');
  const settingInput = document.getElementById('setting-community-name');
  if (titleEl) titleEl.textContent = name;
  if (printTitleEl) printTitleEl.textContent = `${name} 会員名簿`;
  if (settingInput) settingInput.value = name;
}

// データ読み込み＆全体再描画
async function loadData() {
  const result = await api.loadAllData((status, text) => {
    updateSyncStatus(status, text);
  });

  if (result && result.authError) {
    state.members = [];
    state.applications = [];
    renderAllViews();
    return;
  }

  if (result && !result.error) {
    state.isSheetSynced = true;
  }

  state.members = result.members || [];
  state.applications = result.applications || [];

  // スプレッドシートから設定がロードされた場合、ローカルの編集バッファをリセットしUIを最新化
  state.editingBlocks = null;
  state.editingRoles = null;
  if (result && result.settings && result.settings.circulationConfig) {
    state.circulationConfig = result.settings.circulationConfig;
  } else {
    state.circulationConfig = api.getLocalCirculationConfig();
  }
  if (result && result.settings && result.settings.convenienceConfig) {
    state.convenienceConfig = result.settings.convenienceConfig;
  } else {
    state.convenienceConfig = api.getLocalConvenienceConfig();
  }
  populateBlockAndBanDropdowns();
  populateRoleDropdowns();
  updateCommunityTitleDisplay();
  renderBlockSettings();
  renderRoleSettings();
  renderCirculationSettings();
  renderConvenienceSettings();

  // 合言葉入力欄の反映（設定タブ）
  if (result && result.settings) {
    const officerInput = document.getElementById('setting-officer-passcode');
    const adminInput = document.getElementById('setting-admin-passcode');
    if (officerInput && result.settings.passcode) {
      officerInput.value = result.settings.passcode;
    }
    if (adminInput && result.settings.adminPasscode) {
      adminInput.value = result.settings.adminPasscode;
    }
  }

  updateAuthUI();
  renderAllViews();
}

// 全ビュー描画
function renderAllViews() {
  renderMembersList();
  renderApplicationsList();
  renderFeeCollection();
  renderDashboard();
  renderReportsTab();
  updatePendingBadges();
  renderCirculationSettings();
}

// 申請未処理バッジの更新
function updatePendingBadges() {
  const pendingCount = state.applications.filter(a => a.status === '未処理').length;
  const pcBadge = document.getElementById('pc-app-badge');
  const mobileBadge = document.getElementById('mobile-app-badge');

  [pcBadge, mobileBadge].forEach(el => {
    if (!el) return;
    if (pendingCount > 0) {
      el.textContent = pendingCount;
      el.style.display = 'inline-block';
    } else {
      el.style.display = 'none';
    }
  });

  const appCountLabel = document.getElementById('app-count-label');
  if (appCountLabel) {
    appCountLabel.textContent = `未処理: ${pendingCount}件`;
  }
}

// =============================================================================
// タブ切り替え制御
// =============================================================================
function switchTab(targetTabId) {
  // 管理者専用タブの保護
  if (targetTabId === 'tab-admin' && !api.isAdmin()) {
    targetTabId = 'tab-members';
  }

  state.currentTab = targetTabId;

  // コンテンツの切り替え
  document.querySelectorAll('.tab-content').forEach(tab => {
    tab.classList.toggle('active', tab.id === targetTabId);
  });

  // PCナビのアクティブ切り替え
  document.querySelectorAll('.desktop-nav .nav-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-tab') === targetTabId);
  });

  // モバイルナビのアクティブ切り替え
  document.querySelectorAll('.bottom-nav .bottom-nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-tab') === targetTabId);
  });

  // タブに応じた再描画
  if (targetTabId === 'tab-members') renderMembersList();
  if (targetTabId === 'tab-applications') renderApplicationsList();
  if (targetTabId === 'tab-fees') renderFeeCollection();
  if (targetTabId === 'tab-reports') renderReportsTab();
  if (targetTabId === 'tab-admin') {
    renderBlockSettings();
    renderRoleSettings();
    renderCirculationSettings();
    renderConvenienceSettings();
  }
  if (targetTabId === 'tab-settings') {
    const inputGas = document.getElementById('setting-gas-url');
    if (inputGas) inputGas.value = api.getGasUrl();
  }

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// =============================================================================
// TAB 1: 会員名簿一覧・検索・フィルタ描画
// =============================================================================
function getFilteredMembers() {
  const q = normalizeSearchText(state.searchKeyword);
  const { block, ban, role, ban_leader, fee, circulation, status } = state.filters;
  const blockConfig = getBlockConfig();

  const filtered = state.members.filter(m => {
    // 検索語句マッチ
    if (q) {
      const matchName = normalizeSearchText(m.name).includes(q);
      const matchKana = normalizeSearchText(m.kana).includes(q);
      const matchPhone = normalizeSearchText(m.phone).includes(q) || normalizeSearchText(m.phone2 || '').includes(q);
      const matchAddress = normalizeSearchText(m.address).includes(q);
      const matchId = normalizeSearchText(m.id).includes(q);
      const matchFamily = normalizeSearchText(m.family_members).includes(q);
      if (!matchName && !matchKana && !matchPhone && !matchAddress && !matchId && !matchFamily) {
        return false;
      }
    }

    // ブロックフィルター
    if (block && block !== 'all') {
      const memberBlock = getBanBlockName(m.ban, blockConfig);
      if (memberBlock !== block) return false;
    }

    // 班フィルター
    if (ban !== 'all' && m.ban !== ban) return false;

    // 役員フィルター
    if (role !== 'all' && m.role !== role) return false;

    // 班長フィルター
    if (ban_leader !== 'all') {
      const isLeader = m.ban_leader === '班長';
      if (ban_leader === '班長' && !isLeader) return false;
      if (ban_leader === 'なし' && isLeader) return false;
    }

    // 会費フィルター
    if (fee !== 'all' && m.fee_status !== fee) return false;

    // 回覧方法フィルター
    if (circulation !== 'all' && (m.circulation || '紙') !== circulation) return false;

    // 会員状態フィルター
    if (status !== 'all' && m.status !== status) return false;

    return true;
  });

  // ソート順の適用（初期値: 班、会員ID順）
  const sortOrder = state.memberSortOrder || 'ban_id';
  return filtered.sort((a, b) => {
    if (sortOrder === 'ban_id') {
      const banA = String(a.ban || '').trim();
      const banB = String(b.ban || '').trim();
      if (banA !== banB) {
        if (!banA) return 1;
        if (!banB) return -1;
        const banCmp = banA.localeCompare(banB, 'ja', { numeric: true });
        if (banCmp !== 0) return banCmp;
      }
    }
    return String(a.id || '').localeCompare(String(b.id || ''), 'ja', { numeric: true });
  });
}

function renderMembersList() {
  const filtered = getFilteredMembers();
  const countLabel = document.getElementById('member-count-label');
  if (countLabel) countLabel.textContent = `該当: ${filtered.length}件`;

  // 絞り込みアクティブ状態（バッジ・条件チップ）を更新
  updateFilterActiveState();

  // 1. モバイル用カードリスト描画
  const cardsContainer = document.getElementById('member-cards-list');
  if (cardsContainer) {
    if (filtered.length === 0) {
      cardsContainer.innerHTML = `
        <div style="text-align: center; padding: 36px 16px; color: var(--text-muted); background: #ffffff; border-radius: var(--radius-md); border: 1px dashed var(--border-color);">
          <div style="font-size: 2rem; margin-bottom: 8px;">🔍</div>
          <div>条件に一致する会員が見つかりませんでした</div>
        </div>`;
    } else {
      cardsContainer.innerHTML = filtered.map(m => createMemberCardHtml(m)).join('');
    }
  }

  // 2. PC用テーブル描画
  const tableBody = document.getElementById('member-table-body');
  if (tableBody) {
    if (filtered.length === 0) {
      tableBody.innerHTML = `<tr><td colspan="11" style="text-align: center; padding: 24px; color: var(--text-muted);">一致する会員はいません</td></tr>`;
    } else {
      tableBody.innerHTML = filtered.map(m => createMemberTableRowHtml(m)).join('');
    }
  }

  // 表示モード（テーブル / カード）の同期
  setMemberViewMode(state.desktopViewMode || 'table');
}

// 絞り込みエリアの開閉切り替え
function toggleFilterPills(forcedState) {
  const pillsRow = document.getElementById('filter-pills-row');
  const toggleBtn = document.getElementById('btn-toggle-filters');
  const toggleIcon = document.getElementById('toggle-filter-icon');
  const toggleText = document.getElementById('toggle-filter-text');
  if (!pillsRow) return;

  const isCurrentOpen = pillsRow.style.display !== 'none';
  const shouldOpen = typeof forcedState === 'boolean' ? forcedState : !isCurrentOpen;

  if (shouldOpen) {
    pillsRow.style.display = 'flex';
    if (toggleBtn) toggleBtn.classList.add('expanded');
    if (toggleIcon) toggleIcon.textContent = '－';
    if (toggleText) toggleText.textContent = '閉じる';
  } else {
    pillsRow.style.display = 'none';
    if (toggleBtn) toggleBtn.classList.remove('expanded');
    if (toggleIcon) toggleIcon.textContent = '＋';
    if (toggleText) toggleText.textContent = '絞り込み';
  }

  try {
    localStorage.setItem('community_roster_filter_open', shouldOpen ? '1' : '0');
  } catch (e) {
    // ignore
  }
}

// 絞り込み条件のアクティブ状況を更新（バッジ、チップ）
function updateFilterActiveState() {
  const badge = document.getElementById('active-filter-badge');
  const toggleBtn = document.getElementById('btn-toggle-filters');
  const summaryCont = document.getElementById('active-filters-summary');

  const filterKeys = [
    { key: 'block', label: 'ブロック', getEl: () => document.getElementById('filter-block') },
    { key: 'ban', label: '班', getEl: () => document.getElementById('filter-ban') },
    { key: 'role', label: '役員', getEl: () => document.getElementById('filter-role') },
    { key: 'ban_leader', label: '班長', getEl: () => document.getElementById('filter-ban-leader') },
    { key: 'fee', label: '会費', getEl: () => document.getElementById('filter-fee') },
    { key: 'circulation', label: '回覧', getEl: () => document.getElementById('filter-circulation') },
    { key: 'status', label: '状態', getEl: () => document.getElementById('filter-status') }
  ];

  let activeCount = 0;
  const activeChips = [];

  filterKeys.forEach(f => {
    const val = state.filters[f.key];
    if (val && val !== 'all') {
      activeCount++;
      activeChips.push({
        key: f.key,
        label: f.label,
        value: val
      });
    }
  });

  // バッジ更新
  if (badge) {
    if (activeCount > 0) {
      badge.textContent = activeCount;
      badge.style.display = 'inline-block';
    } else {
      badge.style.display = 'none';
    }
  }

  // トグルボタン強調
  if (toggleBtn) {
    if (activeCount > 0) {
      toggleBtn.classList.add('has-active');
    } else {
      toggleBtn.classList.remove('has-active');
    }
  }

  // チップ表示
  if (summaryCont) {
    if (activeChips.length === 0) {
      summaryCont.innerHTML = '';
    } else {
      summaryCont.innerHTML = activeChips.map(c => `
        <span class="active-filter-chip">
          <span>${escapeHtml(c.label)}: ${escapeHtml(c.value)}</span>
          <button type="button" class="active-filter-chip-remove" data-filter-key="${escapeHtml(c.key)}" title="${escapeHtml(c.label)}の絞り込みを解除">×</button>
        </span>
      `).join('');
    }
  }
}

// 絞り込み条件の全リセット
function resetAllFilters() {
  state.filters = {
    block: 'all',
    ban: 'all',
    role: 'all',
    ban_leader: 'all',
    fee: 'all',
    circulation: 'all',
    status: 'all'
  };

  const elBlock = document.getElementById('filter-block');
  const elBan = document.getElementById('filter-ban');
  const elRole = document.getElementById('filter-role');
  const elBanLeader = document.getElementById('filter-ban-leader');
  const elFee = document.getElementById('filter-fee');
  const elCirc = document.getElementById('filter-circulation');
  const elStatus = document.getElementById('filter-status');

  if (elBlock) elBlock.value = 'all';
  updateFilterBanDropdown();
  if (elBan) elBan.value = 'all';
  if (elRole) elRole.value = 'all';
  if (elBanLeader) elBanLeader.value = 'all';
  if (elFee) elFee.value = 'all';
  if (elCirc) elCirc.value = 'all';
  if (elStatus) elStatus.value = 'all';

  renderMembersList();
}

function createMemberCardHtml(m) {
  const isOfficer = m.role && m.role !== '一般会員';
  const isBanLeader = m.ban_leader === '班長';
  const isWithdrawn = m.status === '転出退会';
  const isSuspended = m.status === '休会';

  const statusBadge = isWithdrawn 
    ? `<span class="badge badge-status-withdrawn">⛔ 転出退会</span>`
    : isSuspended 
    ? `<span class="badge badge-status-suspended">⏸️ 休会中</span>`
    : `<span class="badge badge-status-active">現役</span>`;

  const isLine = (m.circulation || '紙') === 'LINE';
  const circBadge = isLine
    ? `<span class="badge badge-circulation-line">📱 LINE</span>`
    : `<span class="badge badge-circulation-paper">📄 紙</span>`;

  const feeClass = m.fee_status === '納入済' ? 'badge-paid' : m.fee_status === '未納' ? 'badge-unpaid' : 'badge-exempt';

  const banLeaderBadge = isBanLeader ? `<span class="badge badge-ban-leader">🚩 班長</span>` : '';
  const officerBadge = isOfficer ? `<span class="badge badge-role highlight">🎖️ ${escapeHtml(m.role)}</span>` : '';

  const cardClass = isWithdrawn ? 'withdrawn' : isSuspended ? 'suspended' : '';
  const nameWithdrawnTag = isWithdrawn ? `<span class="member-withdrawn-tag">退会済</span>` : '';

  const blockName = getBanBlockName(m.ban);
  const blockBadge = blockName ? `<span class="badge-block">${escapeHtml(blockName)}</span>` : '';

  return `
    <div class="member-card ${cardClass}" onclick="openEditMemberModal('${m.id}')">
      <div class="member-card-header">
        <div class="card-tags">
          ${blockBadge}
          <span class="badge badge-ban">${escapeHtml(m.ban || '未割当')}</span>
          ${statusBadge}
          ${circBadge}
          ${banLeaderBadge}
          ${officerBadge}
          <span class="badge ${feeClass}">${escapeHtml(m.fee_status || '未納')}</span>
        </div>
        <span class="badge-id">${escapeHtml(m.id)}</span>
      </div>

      <div class="member-name-row">
        <div class="member-name">${escapeHtml(m.name)}${nameWithdrawnTag}</div>
        <div class="member-kana">${escapeHtml(m.kana)}</div>
      </div>

      <div class="member-info-row">
        <span class="member-info-icon">📍</span>
        <span>${escapeHtml(m.address)}</span>
      </div>

      <div class="member-info-row">
        <span class="member-info-icon">📞</span>
        <a href="tel:${escapeHtml(m.phone)}" class="member-phone-link" onclick="event.stopPropagation();">${escapeHtml(m.phone)}</a>
        ${m.phone2 ? `<span style="margin: 0 4px; color: var(--text-light);">/</span><a href="tel:${escapeHtml(m.phone2)}" class="member-phone-link" onclick="event.stopPropagation();" title="電話番号2">${escapeHtml(m.phone2)}</a>` : ''}
        ${m.email ? `<span style="margin-left: 8px; font-size: 0.8rem; color: var(--text-light);">✉️ ${escapeHtml(m.email)}</span>` : ''}
      </div>

      <div class="member-card-footer">
        <button type="button" class="btn-card-action primary" onclick="event.stopPropagation(); openEditMemberModal('${m.id}')">
          詳細・編集
        </button>
      </div>
    </div>
  `;
}

function createMemberTableRowHtml(m) {
  const isOfficer = m.role && m.role !== '一般会員';
  const isBanLeader = m.ban_leader === '班長';
  const isWithdrawn = m.status === '転出退会';
  const isSuspended = m.status === '休会';

  const statusBadge = isWithdrawn 
    ? `<span class="badge badge-status-withdrawn">⛔ 転出退会</span>`
    : isSuspended 
    ? `<span class="badge badge-status-suspended">⏸️ 休会中</span>`
    : `<span class="badge badge-status-active">現役</span>`;

  const isLine = (m.circulation || '紙') === 'LINE';
  const circBadge = isLine
    ? `<span class="badge badge-circulation-line">📱 LINE</span>`
    : `<span class="badge badge-circulation-paper">📄 紙</span>`;

  const feeClass = m.fee_status === '納入済' ? 'badge-paid' : m.fee_status === '未納' ? 'badge-unpaid' : 'badge-exempt';
  const rowClass = isWithdrawn ? 'row-withdrawn' : isSuspended ? 'row-suspended' : '';
  const nameWithdrawnTag = isWithdrawn ? `<span class="member-withdrawn-tag">退会済</span>` : '';

  const blockName = getBanBlockName(m.ban);
  const blockBadge = blockName ? `<span class="badge-block">${escapeHtml(blockName)}</span>` : '';

  const banLeaderBadge = isBanLeader ? `<span class="badge badge-ban-leader">🚩 班長</span>` : '<span style="color: var(--text-light); font-size: 0.8rem;">-</span>';

  return `
    <tr class="${rowClass}" onclick="openEditMemberModal('${m.id}')">
      <td><span class="badge-id">${escapeHtml(m.id)}</span></td>
      <td>${blockBadge}<span class="badge badge-ban">${escapeHtml(m.ban || '未割当')}</span></td>
      <td>
        <strong>${escapeHtml(m.name)}</strong>${nameWithdrawnTag}
        <div style="font-size: 0.75rem; color: var(--text-muted);">${escapeHtml(m.kana)}</div>
      </td>
      <td>${statusBadge}</td>
      <td>${circBadge}</td>
      <td>
        <a href="tel:${escapeHtml(m.phone)}" class="member-phone-link" onclick="event.stopPropagation();">${escapeHtml(m.phone)}</a>
        ${m.phone2 ? `<div style="font-size: 0.78rem; margin-top: 2px;"><a href="tel:${escapeHtml(m.phone2)}" class="member-phone-link" onclick="event.stopPropagation();" style="color: var(--text-muted);" title="電話番号2">${escapeHtml(m.phone2)}</a></div>` : ''}
      </td>
      <td style="max-width: 260px; font-size: 0.82rem;">${escapeHtml(m.address)}</td>
      <td><span class="badge badge-role ${isOfficer ? 'highlight' : ''}">${escapeHtml(m.role || '一般会員')}</span></td>
      <td style="text-align: center;">${banLeaderBadge}</td>
      <td><span class="badge ${feeClass}">${escapeHtml(m.fee_status || '未納')}</span></td>
      <td>
        <button type="button" class="btn-card-action primary" onclick="event.stopPropagation(); openEditMemberModal('${m.id}')">
          編集
        </button>
      </td>
    </tr>
  `;
}

// =============================================================================
// TAB 2: 入会申請受付 (Googleフォーム連携) 描画
// =============================================================================
function renderApplicationsList() {
  const container = document.getElementById('applications-list');
  if (!container) return;

  const apps = state.appFilter === 'pending'
    ? state.applications.filter(a => a.status === '未処理')
    : state.applications;

  if (apps.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 40px 16px; color: var(--text-muted); background: #ffffff; border-radius: var(--radius-md); border: 1px dashed var(--border-color);">
        <div style="font-size: 2.2rem; margin-bottom: 8px;">🎉</div>
        <div style="font-weight: 600;">未処理の入会申込はありません</div>
        <div style="font-size: 0.82rem; margin-top: 4px;">住民がGoogleフォームから申し込むと、ここに自動で届きます。</div>
      </div>
    `;
    return;
  }

  container.innerHTML = apps.map(app => {
    const isPending = app.status === '未処理';
    const statusClass = isPending ? 'pending' : app.status === '承認済' ? 'approved' : 'rejected';
    const statusBadge = isPending 
      ? '<span class="badge badge-unpaid">未処理・要確認</span>'
      : app.status === '承認済' 
      ? '<span class="badge badge-paid">承認済・名簿登録済</span>' 
      : '<span class="badge badge-exempt">却下</span>';

    return `
      <div class="app-card ${statusClass}">
        <div class="app-card-header">
          <div>
            ${statusBadge}
            <span style="font-size: 0.8rem; font-weight: 700; margin-left: 6px; color: var(--text-muted);">${escapeHtml(app.id)}</span>
          </div>
          <div class="app-timestamp">申込日時: ${escapeHtml(app.timestamp || '-')}</div>
        </div>

        <div style="display: flex; align-items: baseline; gap: 8px; margin: 6px 0;">
          <h3 style="font-size: 1.2rem; font-weight: 700;">${escapeHtml(app.name)}</h3>
          <span style="font-size: 0.85rem; color: var(--text-muted);">${escapeHtml(app.kana)}</span>
        </div>

        <div class="app-details-grid">
          <div class="app-detail-item">
            <span class="app-detail-label">住所:</span>
            <span>${escapeHtml(app.address)}</span>
          </div>
          <div class="app-detail-item">
            <span class="app-detail-label">連絡先:</span>
            <span>📞 ${escapeHtml(app.phone)} ${app.email ? `| ✉️ ${escapeHtml(app.email)}` : ''}</span>
          </div>
          ${app.join_hope ? `
            <div class="app-detail-item">
              <span class="app-detail-label">入会希望:</span>
              <span style="color: #0284c7; font-weight: 700;">📅 ${escapeHtml(app.join_hope)}</span>
            </div>
          ` : ''}
          <div class="app-detail-item">
            <span class="app-detail-label">希望回覧方法:</span>
            <span style="font-weight: 600;">${app.circulation === 'LINE' ? '📱 LINE通知希望' : '📄 紙の回覧希望'}</span>
          </div>
          <div class="app-detail-item">
            <span class="app-detail-label">電話番号掲載:</span>
            <span>${app.phone_publish === '掲載不可' ? '<span style="color: #dc2626; font-weight: 700;">⛔ 回覧板への掲載不可</span>' : '<span style="color: #16a34a; font-weight: 600;">掲載可</span>'}</span>
          </div>
          ${app.preferred_ban ? `
            <div class="app-detail-item">
              <span class="app-detail-label">希望の班:</span>
              <span style="color: var(--primary); font-weight: 600;">${escapeHtml(app.preferred_ban)}</span>
            </div>
          ` : ''}
          ${(app.household_count > 1 || app.family_members) ? `
            <div class="app-detail-item">
              <span class="app-detail-label">家族構成:</span>
              <span>${app.household_count || 1}名（${escapeHtml(app.family_members || '単身')}）</span>
            </div>
          ` : ''}
          ${app.notes ? `
            <div class="app-detail-item" style="grid-column: 1 / -1;">
              <span class="app-detail-label">備考:</span>
              <span style="color: #475569;">${escapeHtml(app.notes)}</span>
            </div>
          ` : ''}
        </div>

        ${isPending ? `
          <div class="app-actions">
            <button type="button" class="btn-reject" onclick="handleRejectApp('${app.id}')">
              ❌ 却下
            </button>
            <button type="button" class="btn-approve" onclick="openApproveAppModal('${app.id}')">
              ✅ 班を割り当てて承認・名簿本登録
            </button>
          </div>
        ` : `
          <div style="font-size: 0.78rem; color: var(--text-muted); text-align: right; margin-top: 8px;">
            処理日時: ${escapeHtml(app.processed_at || '-')}
          </div>
        `}
      </div>
    `;
  }).join('');
}

// =============================================================================
// TAB 3: 会費集金チェックモード描画
// =============================================================================
function renderFeeCollection() {
  const banSelect = document.getElementById('fee-ban-select');
  if (banSelect && banSelect.value) {
    state.currentFeeBan = banSelect.value;
  }

  // 現役会員のみを抽出
  const banMembers = state.members.filter(m => m.ban === state.currentFeeBan && m.status === '現役');
  const total = banMembers.length;
  const paidCount = banMembers.filter(m => m.fee_status === '納入済').length;
  const exemptCount = banMembers.filter(m => m.fee_status === '免除').length;
  const unpaidCount = total - paidCount - exemptCount;
  const rate = total > 0 ? Math.round((paidCount / (total - exemptCount || 1)) * 100) : 0;

  // プログレスバー更新
  const progressBar = document.getElementById('fee-progress-bar');
  const progressText = document.getElementById('fee-progress-text');
  const countsText = document.getElementById('fee-counts-text');

  if (progressBar) progressBar.style.width = `${Math.min(rate, 100)}%`;
  if (progressText) progressText.textContent = `納入率: ${rate}%`;
  if (countsText) countsText.textContent = `納入済: ${paidCount} / ${total}世帯 (未納: ${unpaidCount}${exemptCount > 0 ? `, 免除: ${exemptCount}` : ''})`;

  // リスト描画
  const container = document.getElementById('fee-collection-list');
  if (!container) return;

  if (banMembers.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 30px; color: var(--text-muted); background: #ffffff; border-radius: var(--radius-md);">
        ${state.currentFeeBan} に所属する現役会員はいません
      </div>`;
    return;
  }

  container.innerHTML = banMembers.map(m => {
    const isPaid = m.fee_status === '納入済';
    const isExempt = m.fee_status === '免除';
    const buttonClass = isPaid ? 'paid' : isExempt ? 'exempt' : 'unpaid';
    const buttonLabel = isPaid ? '✓ 納入済' : isExempt ? '免除' : '未納 (タップ)';

    return `
      <div class="fee-item-card">
        <div class="fee-member-info">
          <div class="fee-member-name">${escapeHtml(m.name)}</div>
          <div class="fee-member-sub">${escapeHtml(m.address)} | ID: ${m.id}</div>
        </div>
        <button type="button" class="btn-fee-toggle ${buttonClass}" onclick="toggleMemberFeeStatus('${m.id}')">
          ${buttonLabel}
        </button>
      </div>
    `;
  }).join('');
}

// 会費ステータスのワンタップ切り替え
async function toggleMemberFeeStatus(memberId) {
  const target = state.members.find(m => m.id === memberId);
  if (!target) return;

  // 納入済 -> 未納、未納 -> 納入済 (免除の場合は未納に切り替え)
  const nextStatus = target.fee_status === '納入済' ? '未納' : '納入済';
  target.fee_status = nextStatus;

  playTone(nextStatus === '納入済' ? 'success' : 'toggle');
  showToast(`${target.name}様: 会費を「${nextStatus}」に更新しました`, nextStatus === '納入済' ? '💴' : '🔄');

  // UI即時反映
  renderFeeCollection();
  renderDashboard();

  // バックグラウンド同期
  await api.updateFeeStatus(memberId, nextStatus, (status, text) => {
    updateSyncStatus(status, text);
  });
}

// =============================================================================
// TAB 4: ダッシュボード統計描画
// =============================================================================
function renderDashboard() {
  const activeMembers = state.members.filter(m => m.status === '現役');
  const totalHouseholds = activeMembers.length;
  const totalPopulation = activeMembers.reduce((sum, m) => sum + (Number(m.household_count) || 1), 0);

  const paidCount = activeMembers.filter(m => m.fee_status === '納入済').length;
  const exemptCount = activeMembers.filter(m => m.fee_status === '免除').length;
  const baseCount = totalHouseholds - exemptCount;
  const feeRate = baseCount > 0 ? Math.round((paidCount / baseCount) * 100) : 0;

  const supportCount = activeMembers.filter(m => m.support_needed && m.support_needed !== 'なし').length;

  // 回覧方法の集計
  const lineCount = activeMembers.filter(m => (m.circulation || '紙') === 'LINE').length;
  const paperCount = totalHouseholds - lineCount;
  const lineRatio = totalHouseholds > 0 ? Math.round((lineCount / totalHouseholds) * 100) : 0;
  const paperRatio = totalHouseholds > 0 ? (100 - lineRatio) : 0;

  document.getElementById('dash-households').textContent = totalHouseholds;
  document.getElementById('dash-members-count').textContent = totalPopulation;
  document.getElementById('dash-fee-rate').textContent = `${feeRate}%`;
  document.getElementById('dash-fee-sub').textContent = `${paidCount} / ${totalHouseholds} 世帯`;
  document.getElementById('dash-support-count').textContent = supportCount;

  const dashLineCountEl = document.getElementById('dash-line-count');
  const dashLineRatioEl = document.getElementById('dash-line-ratio');
  const dashPaperCountEl = document.getElementById('dash-paper-count');
  const dashPaperRatioEl = document.getElementById('dash-paper-ratio');

  if (dashLineCountEl) dashLineCountEl.textContent = `${lineCount} 世帯`;
  if (dashLineRatioEl) dashLineRatioEl.textContent = `${lineRatio}% (デジタル配信)`;
  if (dashPaperCountEl) dashPaperCountEl.textContent = `${paperCount} 世帯`;
  if (dashPaperRatioEl) dashPaperRatioEl.textContent = `${paperRatio}% (要印刷)`;

  // 班別分布バー（ブロックごとにグループ化）
  const banContainer = document.getElementById('ban-distribution-bars');
  if (banContainer) {
    const blockConfig = getBlockConfig();
    const banCounts = {};
    activeMembers.forEach(m => {
      const b = m.ban || '未割当';
      banCounts[b] = (banCounts[b] || 0) + 1;
    });

    const maxCount = Math.max(...Object.values(banCounts), 1);
    let html = '';

    blockConfig.forEach(blk => {
      const blockBans = blk.bans || [];
      const blockTotal = blockBans.reduce((sum, b) => sum + (banCounts[b] || 0), 0);

      html += `
        <div class="dashboard-block-section">
          <div class="dashboard-block-header">
            <span>🏘️ ${escapeHtml(blk.name)}</span>
            <span style="color: var(--text-muted); font-size: 0.78rem;">計 ${blockTotal} 世帯</span>
          </div>
      `;

      if (blockBans.length === 0) {
        html += `<div style="font-size: 0.75rem; color: var(--text-light); padding: 4px 0;">班が登録されていません</div>`;
      } else {
        blockBans.forEach(ban => {
          const count = banCounts[ban] || 0;
          const percent = Math.round((count / maxCount) * 100);
          html += `
            <div class="ban-bar-row">
              <div class="ban-bar-label">${escapeHtml(ban)}</div>
              <div class="ban-bar-track">
                <div class="ban-bar-fill" style="width: ${percent}%;"></div>
              </div>
              <div class="ban-bar-value">${count} 世帯</div>
            </div>
          `;
        });
      }
      html += `</div>`;
    });

    // 設定外の班（未割当など）が存在する場合のフォールバック表示
    const configuredBans = getAllBansFromBlocks(blockConfig);
    const otherBans = Object.keys(banCounts).filter(b => !configuredBans.includes(b) && banCounts[b] > 0);
    if (otherBans.length > 0) {
      const otherTotal = otherBans.reduce((sum, b) => sum + (banCounts[b] || 0), 0);
      html += `
        <div class="dashboard-block-section">
          <div class="dashboard-block-header">
            <span style="color: var(--warning);">⚠️ その他・未分類</span>
            <span style="color: var(--text-muted); font-size: 0.78rem;">計 ${otherTotal} 世帯</span>
          </div>
      `;
      otherBans.forEach(ban => {
        const count = banCounts[ban] || 0;
        const percent = Math.round((count / maxCount) * 100);
        html += `
          <div class="ban-bar-row">
            <div class="ban-bar-label">${escapeHtml(ban)}</div>
            <div class="ban-bar-track">
              <div class="ban-bar-fill" style="width: ${percent}%; background: var(--warning);"></div>
            </div>
            <div class="ban-bar-value">${count} 世帯</div>
          </div>
        `;
      });
      html += `</div>`;
    }

    banContainer.innerHTML = html;
  }

  // 自治会役員一覧
  const officersContainer = document.getElementById('officers-summary-list');
  if (officersContainer) {
    const officers = activeMembers.filter(m => m.role && m.role !== '一般会員');
    if (officers.length === 0) {
      officersContainer.innerHTML = '<div style="color: var(--text-muted); font-size: 0.85rem;">役員は設定されていません</div>';
    } else {
      // 役員マスタ設定の並び順でソート（同一役職内は班順、氏名順）
      const roleOrder = typeof getRoleConfig === 'function' ? getRoleConfig() : (typeof ROLE_LIST !== 'undefined' ? ROLE_LIST : []);
      officers.sort((a, b) => {
        let idxA = roleOrder.indexOf(a.role);
        let idxB = roleOrder.indexOf(b.role);
        if (idxA === -1) idxA = 9999;
        if (idxB === -1) idxB = 9999;
        if (idxA !== idxB) return idxA - idxB;
        const banCompare = (a.ban || '').localeCompare(b.ban || '', 'ja', { numeric: true });
        if (banCompare !== 0) return banCompare;
        return (a.name || '').localeCompare(b.name || '', 'ja');
      });

      officersContainer.innerHTML = officers.map(o => `
        <div style="display: flex; justify-content: space-between; align-items: center; padding: 8px 12px; background: #f8fafc; border-radius: var(--radius-sm); font-size: 0.85rem;">
          <div>
            <strong style="color: var(--primary);">${escapeHtml(o.role)}</strong>:
            <span style="font-weight: 700; margin-left: 4px;">${escapeHtml(o.name)}</span>
            <span style="color: var(--text-muted); font-size: 0.75rem; margin-left: 4px;">(${escapeHtml(o.ban)})</span>
          </div>
          <a href="tel:${escapeHtml(o.phone)}" class="member-phone-link" style="font-size: 0.8rem;">📞 ${escapeHtml(o.phone)}</a>
        </div>
      `).join('');
    }
  }

  // 各班の班長一覧
  const banLeadersContainer = document.getElementById('ban-leaders-summary-list');
  if (banLeadersContainer) {
    const leaders = activeMembers.filter(m => m.ban_leader === '班長');
    if (leaders.length === 0) {
      banLeadersContainer.innerHTML = '<div style="color: var(--text-muted); font-size: 0.85rem;">班長は設定されていません</div>';
    } else {
      // 班名でソート
      leaders.sort((a, b) => (a.ban || '').localeCompare(b.ban || '', 'ja', { numeric: true }));
      banLeadersContainer.innerHTML = leaders.map(l => `
        <div style="display: flex; justify-content: space-between; align-items: center; padding: 8px 12px; background: #fffbeb; border: 1px solid #fde68a; border-radius: var(--radius-sm); font-size: 0.85rem;">
          <div>
            <span class="badge badge-ban-leader" style="margin-right: 6px;">🚩 班長</span>
            <span class="badge badge-ban">${escapeHtml(l.ban || '未割当')}</span>
            <span style="font-weight: 700; margin-left: 6px;">${escapeHtml(l.name)}</span>
          </div>
          <a href="tel:${escapeHtml(l.phone)}" class="member-phone-link" style="font-size: 0.8rem;">📞 ${escapeHtml(l.phone)}</a>
        </div>
      `).join('');
    }
  }
}

// =============================================================================
// TAB 5: 帳票印刷 (A4縦 各種帳票出力)
// =============================================================================

function renderReportsTab() {
  const container = document.getElementById('report-paper-container');
  if (!container) return;

  const reportTypeSelect = document.getElementById('report-select-type');
  const reportType = reportTypeSelect ? reportTypeSelect.value : 'block_ban_leaders';

  const yearInput = document.getElementById('report-param-year');
  const dateInput = document.getElementById('report-param-date');

  // 初期値が空なら現在値から自動設定
  if (yearInput && !yearInput.value) {
    yearInput.value = typeof getFiscalYearWareki === 'function' ? getFiscalYearWareki() : '令和8年度';
  }
  if (dateInput && !dateInput.value) {
    dateInput.value = typeof formatWarekiShortDate === 'function' ? formatWarekiShortDate() : 'R8.9.20';
  }

  const fiscalYear = yearInput ? yearInput.value.trim() : '令和8年度';
  const dateStr = dateInput ? dateInput.value.trim() : 'R8.9.20';

  const isMultiPage = reportType === 'roster_full';
  container.classList.toggle('multi-page-report', isMultiPage);

  if (reportType === 'block_ban_leaders') {
    container.innerHTML = generateBlockBanLeadersReportHtml(fiscalYear, dateStr);
  } else if (reportType === 'block_ban_circulation') {
    container.innerHTML = generateBlockBanCirculationReportHtml(fiscalYear, dateStr);
  } else if (reportType === 'block_ban_circulation_compact') {
    container.innerHTML = generateBlockBanCirculationCompactReportHtml(fiscalYear, dateStr);
  } else if (reportType === 'roster_full') {
    container.innerHTML = generateFullRosterByBanReportHtml(fiscalYear, dateStr);
  }
}

/**
 * 「令和〇年度 ブロック長、班長名簿」のA4縦HTMLを生成
 */
function generateBlockBanLeadersReportHtml(fiscalYear, dateStr) {
  const blockConfig = typeof getBlockConfig === 'function' ? getBlockConfig() : [];
  const members = state.members || [];

  // ブロック設定を昇順ソート
  const sortedBlocks = [...blockConfig].sort((a, b) => {
    return (a.name || '').localeCompare(b.name || '', 'ja', { numeric: true });
  });

  let totalBlocksCount = sortedBlocks.length;
  let totalAllBansCount = 0;
  let grandTotalActiveMembers = 0;

  let tableRowsHtml = '';

  sortedBlocks.forEach(block => {
    const rawBans = block.bans || [];
    // 各ブロック内の班を昇順ソート
    const sortedBans = [...rawBans].sort((a, b) => {
      return (a || '').localeCompare(b || '', 'ja', { numeric: true });
    });

    const banCountInBlock = sortedBans.length;

    // 会員数（現役）が1名以上の班の数をカウント（0の班は除外）
    const activeBansCountInBlock = sortedBans.filter(bName => {
      return members.some(m => isBanMatching(m.ban, bName) && isMemberActive(m));
    }).length;
    totalAllBansCount += activeBansCountInBlock;

    // ブロック表示名（「ブロック」を除外）
    const blockDisplayName = (block.name || '').replace(/ブロック$/, '').trim();

    // rowspan = 班の数 + 小計行(1行)
    const blockRowspan = banCountInBlock > 0 ? (banCountInBlock + 1) : 1;

    let blockActiveTotal = 0;

    if (banCountInBlock === 0) {
      tableRowsHtml += `
        <tr>
          <td class="cell-center cell-bold" rowspan="1">
            ${escapeHtml(blockDisplayName)}<br>
            <span style="font-size: 0.85em; font-weight: normal;">（0班）</span>
          </td>
          <td class="cell-center" colspan="5" style="color: #64748b;">所属する班が設定されていません</td>
        </tr>
      `;
      return;
    }

    sortedBans.forEach((banName, idx) => {
      // 班名から「班」を除外
      const banDisplayName = (banName || '').replace(/班$/, '').trim();

      // 現役会員数
      const activeCount = members.filter(m => isBanMatching(m.ban, banName) && isMemberActive(m)).length;
      blockActiveTotal += activeCount;
      grandTotalActiveMembers += activeCount;

      // 休会会員数
      const suspendedCount = members.filter(m => isBanMatching(m.ban, banName) && String(m.status || '').trim() === '休会').length;

      // 班長（役職・係ではなく班長項目で判定、現役優先）
      const banLeader = members.find(m => isBanMatching(m.ban, banName) && m.ban_leader === '班長' && isMemberActive(m))
        || members.find(m => isBanMatching(m.ban, banName) && m.ban_leader === '班長');
      const leaderName = banLeader ? banLeader.name : '';
      const leaderPhone = banLeader ? (banLeader.phone || banLeader.phone2 || '') : '';

      // 氏名・電話・会員数の表示制御（会員数0の場合は「欠番」赤文字、電話は空白、会員数も空白）
      let nameCellHtml = '';
      let phoneCellHtml = '';
      let activeCountDisplay = '';

      if (activeCount === 0) {
        nameCellHtml = '<span class="report-vacant-note">欠番</span>';
        phoneCellHtml = '';
        activeCountDisplay = '';
      } else {
        nameCellHtml = escapeHtml(leaderName);
        phoneCellHtml = escapeHtml(leaderPhone);
        activeCountDisplay = String(activeCount);
      }

      // ブロック長判定（その班の現役会員で role === 'ブロック長' の人がいるか）
      const hasBlockLeader = members.some(m => isBanMatching(m.ban, banName) && m.role === 'ブロック長' && String(m.status || '').trim() !== '転出退会');
      const banLabel = hasBlockLeader
        ? `◎${escapeHtml(banDisplayName)}`
        : escapeHtml(banDisplayName);

      // 付記（休会会員がいる場合のみ赤文字で表示）
      let noteHtml = '';
      if (suspendedCount > 0) {
        noteHtml = `<span class="report-suspended-note">休会会員${suspendedCount}名を除く</span>`;
      }

      tableRowsHtml += `<tr>`;
      // 最初の行のみブロック名セルを出力（縦結合）
      if (idx === 0) {
        tableRowsHtml += `
          <td class="cell-center cell-bold" rowspan="${blockRowspan}">
            ${escapeHtml(blockDisplayName)}<br>
            <span style="font-size: 0.85em; font-weight: normal;">（${activeBansCountInBlock}班）</span>
          </td>
        `;
      }

      tableRowsHtml += `
          <td class="cell-center">${banLabel}</td>
          <td class="cell-center">${nameCellHtml}</td>
          <td class="cell-left">${phoneCellHtml}</td>
          <td class="cell-right">${activeCountDisplay}</td>
          <td class="cell-left">${noteHtml}</td>
        </tr>
      `;
    });

    // 各ブロックの小計行
    tableRowsHtml += `
      <tr class="subtotal-row">
        <td class="cell-center">計</td>
        <td></td>
        <td></td>
        <td class="cell-right">${blockActiveTotal === 0 ? '' : blockActiveTotal}</td>
        <td></td>
      </tr>
    `;
  });

  // 全ブロックの合計行（最終行）
  tableRowsHtml += `
    <tr class="total-row">
      <td colspan="2" class="cell-center">${totalBlocksCount}ブロック　${totalAllBansCount}班</td>
      <td></td>
      <td></td>
      <td class="cell-right">${grandTotalActiveMembers}</td>
      <td></td>
    </tr>
  `;

  return `
    <div class="report-header-top">
      <div class="report-caution">※取り扱い注意（班長用）</div>
      <div class="report-date">${escapeHtml(dateStr)}時点</div>
    </div>
    <div class="report-title-main">${escapeHtml(fiscalYear)}　ブロック長、班長名簿</div>
    <table class="report-table">
      <thead>
        <tr>
          <th style="width: 14%;">ブロック名</th>
          <th style="width: 8%;">班名</th>
          <th style="width: 21%;">氏名</th>
          <th style="width: 19%;">電話</th>
          <th style="width: 9%;">会員数</th>
          <th style="width: 29%;">付記</th>
        </tr>
      </thead>
      <tbody>
        ${tableRowsHtml}
      </tbody>
    </table>
    <div class="report-footer-note">◎がブロック長になります。</div>
  `;
}

/**
 * 「令和〇年度 ブロック、班別集計表（回覧確認用）」のA4縦HTMLを生成
 */
function generateBlockBanCirculationReportHtml(fiscalYear, dateStr) {
  const blockConfig = typeof getBlockConfig === 'function' ? getBlockConfig() : [];
  const members = state.members || [];
  const circConfig = state.circulationConfig || (typeof api !== 'undefined' && typeof api.getLocalCirculationConfig === 'function' ? api.getLocalCirculationConfig() : {}) || {};

  // ブロック設定を昇順ソート
  const sortedBlocks = [...blockConfig].sort((a, b) => {
    return (a.name || '').localeCompare(b.name || '', 'ja', { numeric: true });
  });

  let totalBlocksCount = sortedBlocks.length;
  let totalAllBansCount = 0;
  let grandTotalActiveMembers = 0;
  let grandTotalPaperMembers = 0;
  let grandTotalNormalMembers = 0;
  let grandTotalAllHouseholdMembers = 0;

  let tableRowsHtml = '';

  sortedBlocks.forEach(block => {
    const rawBans = block.bans || [];
    // 各ブロック内の班を昇順ソート
    const sortedBans = [...rawBans].sort((a, b) => {
      return (a || '').localeCompare(b || '', 'ja', { numeric: true });
    });

    const banCountInBlock = sortedBans.length;

    // 会員数（現役）が1名以上の班の数をカウント（0の班は除外）
    const activeBansCountInBlock = sortedBans.filter(bName => {
      return members.some(m => isBanMatching(m.ban, bName) && isMemberActive(m));
    }).length;
    totalAllBansCount += activeBansCountInBlock;

    // ブロック表示名（「ブロック」を除外）
    const blockDisplayName = (block.name || '').replace(/ブロック$/, '').trim();

    // rowspan = 班の数 + 小計行(1行)
    const blockRowspan = banCountInBlock > 0 ? (banCountInBlock + 1) : 1;

    let blockActiveTotal = 0;
    let blockPaperTotal = 0;
    let blockNormalTotal = 0;
    let blockAllHouseholdTotal = 0;

    if (banCountInBlock === 0) {
      tableRowsHtml += `
        <tr>
          <td class="cell-center cell-bold" rowspan="1">
            ${escapeHtml(blockDisplayName)}<br>
            <span style="font-size: 0.85em; font-weight: normal;">（0班）</span>
          </td>
          <td class="cell-center" colspan="7" style="color: #64748b;">所属する班が設定されていません</td>
        </tr>
      `;
      return;
    }

    sortedBans.forEach((banName, idx) => {
      // 班名から「班」を除外
      const banDisplayName = (banName || '').replace(/班$/, '').trim();

      // 現役会員
      const banActiveMembers = members.filter(m => isBanMatching(m.ban, banName) && isMemberActive(m));
      const activeCount = banActiveMembers.length;
      const paperCount = banActiveMembers.filter(m => String(m.circulation || '紙').trim() !== 'LINE').length;

      // 回覧配布設定（通常時・全世帯時）
      const banCfg = circConfig[banName] || {};
      const normalCount = (banCfg.normalCount !== undefined && banCfg.normalCount !== null)
        ? Number(banCfg.normalCount)
        : (activeCount > 0 ? 1 : 0);
      const allHouseholdCount = (banCfg.allHouseholdCount !== undefined && banCfg.allHouseholdCount !== null)
        ? Number(banCfg.allHouseholdCount)
        : activeCount;

      blockActiveTotal += activeCount;
      blockPaperTotal += paperCount;
      const normalCountNum = (activeCount === 0 && !banCfg.normalCount) ? 0 : (Number(normalCount) || 0);
      const allHouseholdCountNum = (activeCount === 0 && !banCfg.allHouseholdCount) ? 0 : (Number(allHouseholdCount) || 0);
      blockNormalTotal += normalCountNum;
      blockAllHouseholdTotal += allHouseholdCountNum;

      grandTotalActiveMembers += activeCount;
      grandTotalPaperMembers += paperCount;
      grandTotalNormalMembers += normalCountNum;
      grandTotalAllHouseholdMembers += allHouseholdCountNum;

      // 班長（現役優先）
      const banLeader = members.find(m => isBanMatching(m.ban, banName) && m.ban_leader === '班長' && isMemberActive(m))
        || members.find(m => isBanMatching(m.ban, banName) && m.ban_leader === '班長');
      const leaderName = banLeader ? banLeader.name : '';
      const leaderPhone = banLeader ? (banLeader.phone || banLeader.phone2 || '') : '';

      // 氏名・電話・数値列の表示制御（会員数0の場合は「欠番」赤文字、数値は空欄）
      let nameCellHtml = '';
      let phoneCellHtml = '';
      let activeCountDisplay = '';
      let paperCountDisplay = '';
      let normalCountDisplay = '';
      let allHouseholdCountDisplay = '';

      if (activeCount === 0) {
        nameCellHtml = '<span class="report-vacant-note">欠番</span>';
        phoneCellHtml = '';
        activeCountDisplay = '';
        paperCountDisplay = '';
        normalCountDisplay = '';
        allHouseholdCountDisplay = '';
      } else {
        nameCellHtml = escapeHtml(leaderName);
        phoneCellHtml = escapeHtml(leaderPhone);
        activeCountDisplay = String(activeCount);
        paperCountDisplay = String(paperCount);
        normalCountDisplay = String(normalCount);
        allHouseholdCountDisplay = String(allHouseholdCount);
      }

      // ブロック長判定（その班の現役会員で role === 'ブロック長' の人がいるか）
      const hasBlockLeader = members.some(m => isBanMatching(m.ban, banName) && m.role === 'ブロック長' && String(m.status || '').trim() !== '転出退会');
      const banLabel = hasBlockLeader
        ? `◎${escapeHtml(banDisplayName)}`
        : escapeHtml(banDisplayName);

      tableRowsHtml += `<tr>`;
      // 最初の行のみブロック名セルを出力（縦結合）
      if (idx === 0) {
        tableRowsHtml += `
          <td class="cell-center cell-bold" rowspan="${blockRowspan}">
            ${escapeHtml(blockDisplayName)}<br>
            <span style="font-size: 0.85em; font-weight: normal;">（${activeBansCountInBlock}班）</span>
          </td>
        `;
      }

      tableRowsHtml += `
          <td class="cell-center">${banLabel}</td>
          <td class="cell-center">${nameCellHtml}</td>
          <td class="cell-left">${phoneCellHtml}</td>
          <td class="cell-right">${activeCountDisplay}</td>
          <td class="cell-right">${paperCountDisplay}</td>
          <td class="cell-right">${normalCountDisplay}</td>
          <td class="cell-right">${allHouseholdCountDisplay}</td>
        </tr>
      `;
    });

    // 各ブロックの小計行
    tableRowsHtml += `
      <tr class="subtotal-row">
        <td class="cell-center">計</td>
        <td></td>
        <td></td>
        <td class="cell-right">${blockActiveTotal === 0 ? '' : blockActiveTotal}</td>
        <td class="cell-right">${blockPaperTotal === 0 ? '' : blockPaperTotal}</td>
        <td class="cell-right">${blockNormalTotal === 0 ? '' : blockNormalTotal}</td>
        <td class="cell-right">${blockAllHouseholdTotal === 0 ? '' : blockAllHouseholdTotal}</td>
      </tr>
    `;
  });

  // 全ブロックの合計行（最終行）
  tableRowsHtml += `
    <tr class="total-row">
      <td colspan="2" class="cell-center">${totalBlocksCount}ブロック　${totalAllBansCount}班</td>
      <td></td>
      <td></td>
      <td class="cell-right">${grandTotalActiveMembers}</td>
      <td class="cell-right">${grandTotalPaperMembers}</td>
      <td class="cell-right">${grandTotalNormalMembers}</td>
      <td class="cell-right">${grandTotalAllHouseholdMembers}</td>
    </tr>
  `;

  return `
    <div class="report-header-top">
      <div class="report-caution">※取り扱い注意（役員・班長用）</div>
      <div class="report-date">${escapeHtml(dateStr)}時点</div>
    </div>
    <div class="report-title-main">${escapeHtml(fiscalYear)}　ブロック、班別集計表（回覧確認用）</div>
    <table class="report-table report-table-circulation">
      <thead>
        <tr>
          <th style="width: 13%;">ブロック名</th>
          <th style="width: 7%;">班名</th>
          <th style="width: 20%;">氏名</th>
          <th style="width: 16%;">電話</th>
          <th style="width: 11%;">会員世帯数</th>
          <th style="width: 11%;">紙での回覧希望<br>（世帯数）</th>
          <th style="width: 11%;">通常時回覧版配布<br>（部数）</th>
          <th style="width: 11%;">全世帯回覧時配布<br>（部数）</th>
        </tr>
      </thead>
      <tbody>
        ${tableRowsHtml}
      </tbody>
    </table>
    <div class="report-footer-note">◎がブロック長になります。</div>
  `;
}

/**
 * 「令和〇年度 ブロック、班別集計表（回覧確認用）（携帯用）」のHTMLを生成
 * （氏名・電話番号を削除し、ブロック名・班名・会員数・紙回覧・LINE回覧のみのコンパクト版）
 */
function generateBlockBanCirculationCompactReportHtml(fiscalYear, dateStr) {
  const blockConfig = typeof getBlockConfig === 'function' ? getBlockConfig() : [];
  const members = state.members || [];
  const circConfig = state.circulationConfig || (typeof api !== 'undefined' && typeof api.getLocalCirculationConfig === 'function' ? api.getLocalCirculationConfig() : {}) || {};

  // ブロック設定を昇順ソート
  const sortedBlocks = [...blockConfig].sort((a, b) => {
    return (a.name || '').localeCompare(b.name || '', 'ja', { numeric: true });
  });

  let totalBlocksCount = sortedBlocks.length;
  let totalAllBansCount = 0;
  let grandTotalActiveMembers = 0;
  let grandTotalPaperMembers = 0;
  let grandTotalNormalMembers = 0;
  let grandTotalAllHouseholdMembers = 0;

  let tableRowsHtml = '';

  sortedBlocks.forEach(block => {
    const rawBans = block.bans || [];
    // 各ブロック内の班を昇順ソート
    const sortedBans = [...rawBans].sort((a, b) => {
      return (a || '').localeCompare(b || '', 'ja', { numeric: true });
    });

    const banCountInBlock = sortedBans.length;

    // 会員数（現役）が1名以上の班の数をカウント（0の班は除外）
    const activeBansCountInBlock = sortedBans.filter(bName => {
      return members.some(m => isBanMatching(m.ban, bName) && isMemberActive(m));
    }).length;
    totalAllBansCount += activeBansCountInBlock;

    // ブロック表示名（「ブロック」を除外）
    const blockDisplayName = (block.name || '').replace(/ブロック$/, '').trim();

    // rowspan = 班の数 + 小計行(1行)
    const blockRowspan = banCountInBlock > 0 ? (banCountInBlock + 1) : 1;

    let blockActiveTotal = 0;
    let blockPaperTotal = 0;
    let blockNormalTotal = 0;
    let blockAllHouseholdTotal = 0;

    if (banCountInBlock === 0) {
      tableRowsHtml += `
        <tr>
          <td class="cell-center cell-bold" rowspan="1">
            ${escapeHtml(blockDisplayName)}<br>
            <span style="font-size: 0.85em; font-weight: normal;">（0班）</span>
          </td>
          <td class="cell-center" colspan="5" style="color: #64748b;">所属する班が設定されていません</td>
        </tr>
      `;
      return;
    }

    sortedBans.forEach((banName, idx) => {
      // 班名から「班」を除外
      const banDisplayName = (banName || '').replace(/班$/, '').trim();

      // 現役会員
      const banActiveMembers = members.filter(m => isBanMatching(m.ban, banName) && isMemberActive(m));
      const activeCount = banActiveMembers.length;
      const paperCount = banActiveMembers.filter(m => String(m.circulation || '紙').trim() !== 'LINE').length;

      // 回覧配布設定（通常時・全世帯時）
      const banCfg = circConfig[banName] || {};
      const normalCount = (banCfg.normalCount !== undefined && banCfg.normalCount !== null)
        ? Number(banCfg.normalCount)
        : (activeCount > 0 ? 1 : 0);
      const allHouseholdCount = (banCfg.allHouseholdCount !== undefined && banCfg.allHouseholdCount !== null)
        ? Number(banCfg.allHouseholdCount)
        : activeCount;

      blockActiveTotal += activeCount;
      blockPaperTotal += paperCount;
      const normalCountNum = (activeCount === 0 && !banCfg.normalCount) ? 0 : (Number(normalCount) || 0);
      const allHouseholdCountNum = (activeCount === 0 && !banCfg.allHouseholdCount) ? 0 : (Number(allHouseholdCount) || 0);
      blockNormalTotal += normalCountNum;
      blockAllHouseholdTotal += allHouseholdCountNum;

      grandTotalActiveMembers += activeCount;
      grandTotalPaperMembers += paperCount;
      grandTotalNormalMembers += normalCountNum;
      grandTotalAllHouseholdMembers += allHouseholdCountNum;

      // 表示制御（会員数0の場合は「欠番」、数値は空欄）
      let activeCountDisplay = '';
      let paperCountDisplay = '';
      let normalCountDisplay = '';
      let allHouseholdCountDisplay = '';

      if (activeCount === 0) {
        activeCountDisplay = '<span class="report-vacant-note">欠番</span>';
        paperCountDisplay = '';
        normalCountDisplay = '';
        allHouseholdCountDisplay = '';
      } else {
        activeCountDisplay = String(activeCount);
        paperCountDisplay = String(paperCount);
        normalCountDisplay = String(normalCount);
        allHouseholdCountDisplay = String(allHouseholdCount);
      }

      // ブロック長判定（その班の現役会員で role === 'ブロック長' の人がいるか）
      const hasBlockLeader = members.some(m => isBanMatching(m.ban, banName) && m.role === 'ブロック長' && String(m.status || '').trim() !== '転出退会');
      const banLabel = hasBlockLeader
        ? `◎${escapeHtml(banDisplayName)}`
        : escapeHtml(banDisplayName);

      tableRowsHtml += `<tr>`;
      // 最初の行のみブロック名セルを出力（縦結合）
      if (idx === 0) {
        tableRowsHtml += `
          <td class="cell-center cell-bold" rowspan="${blockRowspan}">
            ${escapeHtml(blockDisplayName)}<br>
            <span style="font-size: 0.85em; font-weight: normal;">（${activeBansCountInBlock}班）</span>
          </td>
        `;
      }

      tableRowsHtml += `
          <td class="cell-center" style="white-space: nowrap;">${banLabel}</td>
          <td class="cell-right">${activeCountDisplay}</td>
          <td class="cell-right">${paperCountDisplay}</td>
          <td class="cell-right">${normalCountDisplay}</td>
          <td class="cell-right">${allHouseholdCountDisplay}</td>
        </tr>
      `;
    });

    // 各ブロックの小計行
    tableRowsHtml += `
      <tr class="subtotal-row">
        <td class="cell-center" style="white-space: nowrap;">計</td>
        <td class="cell-right">${blockActiveTotal === 0 ? '' : blockActiveTotal}</td>
        <td class="cell-right">${blockPaperTotal === 0 ? '' : blockPaperTotal}</td>
        <td class="cell-right">${blockNormalTotal === 0 ? '' : blockNormalTotal}</td>
        <td class="cell-right">${blockAllHouseholdTotal === 0 ? '' : blockAllHouseholdTotal}</td>
      </tr>
    `;
  });

  // 全ブロックの合計行（最終行）
  tableRowsHtml += `
    <tr class="total-row">
      <td colspan="2" class="cell-center" style="white-space: nowrap;">${totalBlocksCount}ブロック　${totalAllBansCount}班</td>
      <td class="cell-right">${grandTotalActiveMembers}</td>
      <td class="cell-right">${grandTotalPaperMembers}</td>
      <td class="cell-right">${grandTotalNormalMembers}</td>
      <td class="cell-right">${grandTotalAllHouseholdMembers}</td>
    </tr>
  `;

  return `
    <div class="report-header-top" style="max-width: 620px; margin: 0 auto 6px auto;">
      <div class="report-caution">※回覧確認用（携帯用）</div>
      <div class="report-date">${escapeHtml(dateStr)}時点</div>
    </div>
    <div class="report-title-main" style="max-width: 620px; margin: 0 auto 12px auto;">${escapeHtml(fiscalYear)}　ブロック、班別集計表（回覧確認用）</div>
    <table class="report-table report-table-compact">
      <thead>
        <tr>
          <th style="width: 16%;">ブロック名</th>
          <th style="width: 12%;">班名</th>
          <th style="width: 18%;">会員世帯数</th>
          <th style="width: 18%;">紙での回覧希望<br>（世帯数）</th>
          <th style="width: 18%;">通常時回覧版配布<br>（部数）</th>
          <th style="width: 18%;">全世帯回覧時配布<br>（部数）</th>
        </tr>
      </thead>
      <tbody>
        ${tableRowsHtml}
      </tbody>
    </table>
    <div class="report-footer-note" style="max-width: 620px; margin: 6px auto 0 auto; text-align: center;">◎がブロック長になります。会員世帯数は現役会員のみを集計しています。</div>
  `;
}

/**
 * 「市野谷自治会 班名簿（会員名簿全件一覧）」の班別ページHTMLを生成
 * 印刷時は班ごとに1ページになるよう改ページ制御を行う
 */
function generateFullRosterByBanReportHtml(fiscalYear, dateStr) {
  const blockConfig = typeof getBlockConfig === 'function' ? getBlockConfig() : [];
  const members = state.members || [];

  // 転出退会・退会を除外（現役・休会を対象）
  const targetMembers = members.filter(m => {
    const st = String(m.status || '').trim();
    return st !== '転出退会' && st !== '退会';
  });

  // ブロック設定順に班リストを収集
  const sortedBlocks = [...blockConfig].sort((a, b) => {
    return (a.name || '').localeCompare(b.name || '', 'ja', { numeric: true });
  });

  const orderedBans = [];
  sortedBlocks.forEach(block => {
    const sortedBans = [...(block.bans || [])].sort((a, b) => {
      return (a || '').localeCompare(b || '', 'ja', { numeric: true });
    });
    sortedBans.forEach(banName => {
      const trimmed = String(banName || '').trim();
      if (trimmed && !orderedBans.includes(trimmed)) {
        orderedBans.push(trimmed);
      }
    });
  });

  // ブロック設定外の班に所属する会員がいれば末尾に追加
  const extraBans = [];
  targetMembers.forEach(m => {
    const mBan = String(m.ban || '').trim();
    if (!mBan) return;
    const matched = orderedBans.some(b => isBanMatching(mBan, b));
    if (!matched && !extraBans.includes(mBan)) {
      extraBans.push(mBan);
    }
  });
  extraBans.sort((a, b) => a.localeCompare(b, 'ja', { numeric: true }));
  orderedBans.push(...extraBans);

  const pagesHtml = [];

  orderedBans.forEach(banName => {
    const banMembers = targetMembers
      .filter(m => isBanMatching(m.ban, banName))
      .sort((a, b) => String(a.id || '').localeCompare(String(b.id || ''), 'ja', { numeric: true }));

    // 所属会員が0件の班（欠番等）はページを出力しない
    if (banMembers.length === 0) return;

    let activeCount = 0;
    let paperTotal = 0;
    let lineTotal = 0;

    const rowsHtml = banMembers.map((m, idx) => {
      const st = String(m.status || '').trim();
      const isSuspended = st === '休会';
      const circ = String(m.circulation || '紙').trim();
      const isLine = circ === 'LINE';

      if (!isSuspended) {
        activeCount++;
        if (isLine) {
          lineTotal++;
        } else {
          paperTotal++;
        }
      }

      const paperMark = !isSuspended && !isLine ? '○' : '';
      const lineMark = !isSuspended && isLine ? '○' : '';
      const phoneStr = m.phone || m.phone2 || '';

      // 付記（班長・役員・休会・備考）
      const notesParts = [];
      if (m.ban_leader === '班長') {
        notesParts.push('班長');
      }
      if (m.role && m.role !== '一般会員' && m.role !== 'なし') {
        notesParts.push(escapeHtml(m.role));
      }
      if (isSuspended) {
        notesParts.push('<span class="report-suspended-note">休会中</span>');
      }
      if (m.notes && String(m.notes).trim() !== '') {
        notesParts.push(escapeHtml(String(m.notes).trim()));
      }
      const noteHtml = notesParts.join(' / ');

      const banVerticalHtml = escapeHtml(banName).replace(/[-－−‐‑–—ー]/g, '<span class="ban-vertical-hyphen">-</span>');
      const banCellHtml = idx === 0
        ? `<td class="cell-center cell-bold ban-vertical-cell" rowspan="${banMembers.length}"><span class="ban-vertical-text">${banVerticalHtml}</span></td>`
        : '';

      return `
        <tr>
          ${banCellHtml}
          <td class="cell-center">${idx + 1}</td>
          <td class="cell-left">${escapeHtml(m.name || '')}</td>
          <td class="cell-left">${escapeHtml(m.address || '')}</td>
          <td class="cell-left" style="white-space: nowrap;">${escapeHtml(phoneStr)}</td>
          <td class="cell-center">${paperMark}</td>
          <td class="cell-center">${lineMark}</td>
          <td class="cell-left">${noteHtml}</td>
        </tr>
      `;
    }).join('');

    pagesHtml.push(`
      <div class="report-ban-page">
        <div class="report-header-top">
          <div class="report-caution">※取り扱い注意</div>
          <div class="report-date">${escapeHtml(dateStr)}時点</div>
        </div>
        <div class="report-title-main">市野谷自治会　班名簿</div>
        <table class="report-table report-table-roster-ban">
          <thead>
            <tr>
              <th rowspan="2" style="width: 4.5%;">班<br>名</th>
              <th rowspan="2" style="width: 4.5%;">No</th>
              <th rowspan="2" style="width: 16%;">氏名</th>
              <th rowspan="2" style="width: 27%;">住所</th>
              <th rowspan="2" style="width: 15%;">電話番号</th>
              <th colspan="2" style="width: 11%;">回覧の方法</th>
              <th rowspan="2" style="width: 22%;">付記</th>
            </tr>
            <tr>
              <th style="width: 5.5%;">紙</th>
              <th style="width: 5.5%;">LINE</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
            <tr class="total-row">
              <td colspan="5" class="cell-center">${escapeHtml(banName)} 合計（現役 ${activeCount}世帯 / 全 ${banMembers.length}件）</td>
              <td class="cell-center">${paperTotal}</td>
              <td class="cell-center">${lineTotal}</td>
              <td></td>
            </tr>
          </tbody>
        </table>
      </div>
    `);
  });

  if (pagesHtml.length === 0) {
    return `
      <div style="text-align: center; padding: 40px; color: #64748b;">
        表示対象の会員データがありません。
      </div>
    `;
  }

  return pagesHtml.join('');
}

// =============================================================================
// モーダル操作: 会員登録・編集
// =============================================================================
function openAddMemberModal() {
  if (!api.isAdmin()) {
    alert('新規会員の登録には管理者権限が必要です。\n管理者の合言葉（パスコード）で再認証してください。');
    openAuthModal('新規登録を行うには管理者合言葉を入力してください');
    return;
  }

  state.activeMember = null;
  document.getElementById('modal-member-title').textContent = '新規会員の登録';
  document.getElementById('edit-member-is-new').value = 'true';
  const saveBtn = document.getElementById('btn-save-member');
  const deleteBtn = document.getElementById('btn-delete-member');
  if (saveBtn) saveBtn.style.display = 'inline-block';
  if (deleteBtn) deleteBtn.style.display = 'none';

  // 入力フィールドを活性化
  const inputs = document.querySelectorAll('#form-member input, #form-member select');
  inputs.forEach(el => {
    if (el.id === 'm-id' || el.id === 'edit-member-is-new') return;
    el.disabled = false;
  });

  // フォーム初期化
  const nextId = getNextMemberId(state.members);
  document.getElementById('m-id').value = nextId;
  document.getElementById('m-ban').value = BAN_LIST[0] || '1班';
  document.getElementById('m-name').value = '';
  document.getElementById('m-kana').value = '';
  document.getElementById('m-phone').value = '';
  document.getElementById('m-phone2').value = '';
  document.getElementById('m-email').value = '';
  document.getElementById('m-address').value = '';
  document.getElementById('m-role').value = '一般会員';
  document.getElementById('m-ban-leader').value = 'なし';
  document.getElementById('m-circulation').value = '紙';
  document.getElementById('m-fee-status').value = '未納';
  document.getElementById('m-status').value = '現役';
  document.getElementById('m-join-date').value = formatCurrentDate();
  document.getElementById('m-notes').value = '';

  document.getElementById('modal-member').classList.add('active');
}

function openEditMemberModal(memberId) {
  const member = state.members.find(m => m.id === memberId);
  if (!member) return;

  state.activeMember = member;
  const isAdmin = api.isAdmin();

  document.getElementById('modal-member-title').textContent = isAdmin
    ? `会員情報の編集 (${member.id})`
    : `会員情報の詳細 (${member.id}) [閲覧専用]`;
  document.getElementById('edit-member-is-new').value = 'false';
  
  const saveBtn = document.getElementById('btn-save-member');
  const deleteBtn = document.getElementById('btn-delete-member');
  if (saveBtn) saveBtn.style.display = isAdmin ? 'inline-block' : 'none';
  if (deleteBtn) deleteBtn.style.display = isAdmin ? 'inline-block' : 'none';

  // 一般役員の場合は閲覧専用（disabled）に設定
  const inputs = document.querySelectorAll('#form-member input, #form-member select');
  inputs.forEach(el => {
    if (el.id === 'm-id' || el.id === 'edit-member-is-new') return;
    el.disabled = !isAdmin;
  });

  document.getElementById('m-id').value = member.id;
  const mBanSelect = document.getElementById('m-ban');
  if (member.ban && !mBanSelect.querySelector(`option[value="${member.ban}"]`)) {
    const opt = document.createElement('option');
    opt.value = member.ban;
    opt.textContent = `${member.ban} (未割当)`;
    mBanSelect.appendChild(opt);
  }
  mBanSelect.value = member.ban || BAN_LIST[0] || '1班';
  document.getElementById('m-name').value = member.name || '';
  document.getElementById('m-kana').value = member.kana || '';
  document.getElementById('m-phone').value = member.phone || '';
  document.getElementById('m-phone2').value = member.phone2 || '';
  document.getElementById('m-email').value = member.email || '';
  document.getElementById('m-address').value = member.address || '';
  const mRoleSelect = document.getElementById('m-role');
  if (member.role && !mRoleSelect.querySelector(`option[value="${member.role}"]`)) {
    const opt = document.createElement('option');
    opt.value = member.role;
    opt.textContent = `${member.role} (未登録)`;
    mRoleSelect.appendChild(opt);
  }
  mRoleSelect.value = member.role || (ROLE_LIST.includes('一般会員') ? '一般会員' : (ROLE_LIST[0] || '一般会員'));
  document.getElementById('m-ban-leader').value = member.ban_leader === '班長' ? '班長' : 'なし';
  document.getElementById('m-circulation').value = member.circulation || '紙';
  document.getElementById('m-fee-status').value = member.fee_status || '未納';
  document.getElementById('m-status').value = member.status || '現役';
  document.getElementById('m-join-date').value = normalizeDateToYmd(member.join_date);
  document.getElementById('m-notes').value = member.notes || '';

  document.getElementById('modal-member').classList.add('active');
}

function closeMemberModal() {
  document.getElementById('modal-member').classList.remove('active');
  state.activeMember = null;
  // disabledを解除
  const inputs = document.querySelectorAll('#form-member input, #form-member select');
  inputs.forEach(el => {
    if (el.id === 'm-id' || el.id === 'edit-member-is-new') return;
    el.disabled = false;
  });
}

// 会員保存処理
async function handleSaveMember() {
  if (!api.isAdmin()) {
    alert('会員情報の保存には管理者権限が必要です。');
    return;
  }
  const name = document.getElementById('m-name').value.trim();
  const phone = document.getElementById('m-phone').value.trim();
  const address = document.getElementById('m-address').value.trim();

  if (!name || !phone || !address) {
    alert('氏名、電話番号1、住所は必須項目です。');
    return;
  }

  const isNew = document.getElementById('edit-member-is-new').value === 'true';
  const memberData = {
    id: document.getElementById('m-id').value.trim(),
    ban: document.getElementById('m-ban').value,
    name: name,
    kana: document.getElementById('m-kana').value.trim(),
    phone: formatPhoneNumber(phone),
    phone2: formatPhoneNumber(document.getElementById('m-phone2').value.trim()),
    email: document.getElementById('m-email').value.trim(),
    address: address,
    household_count: state.activeMember?.household_count || 1,
    role: document.getElementById('m-role').value,
    ban_leader: document.getElementById('m-ban-leader').value === '班長' ? '班長' : 'なし',
    circulation: document.getElementById('m-circulation').value || '紙',
    family_members: state.activeMember?.family_members || '',
    fee_status: document.getElementById('m-fee-status').value,
    support_needed: state.activeMember?.support_needed || 'なし',
    status: document.getElementById('m-status').value,
    join_date: normalizeDateToYmd(document.getElementById('m-join-date').value),
    notes: document.getElementById('m-notes').value.trim()
  };

  closeMemberModal();
  playTone('success');
  showToast(isNew ? '新会員を登録しました' : '会員情報を更新しました', '💾');

  if (isNew) {
    state.members.unshift(memberData);
  } else {
    const idx = state.members.findIndex(m => m.id === memberData.id);
    if (idx !== -1) state.members[idx] = memberData;
  }

  renderAllViews();

  // バックグラウンド同期
  await api.saveMember(memberData, isNew, (status, text) => {
    updateSyncStatus(status, text);
  });
}

// 会員の退会・削除処理
async function handleDeleteMember() {
  if (!state.activeMember) return;
  const id = state.activeMember.id;
  const name = state.activeMember.name;

  const isHard = confirm(`「${name} 様 (${id})」の処理を選択してください。\n\n[OK]: 転出退会としてステータス変更（名簿履歴に残す）\n[キャンセル]: 処理を中止`);
  if (!isHard) return;

  closeMemberModal();
  playTone('delete');
  showToast(`${name} 様を「転出退会」に変更しました`, '🚪');

  const target = state.members.find(m => m.id === id);
  if (target) {
    target.status = '転出退会';
  }

  renderAllViews();

  await api.deleteMember(id, false, (status, text) => {
    updateSyncStatus(status, text);
  });
}

// =============================================================================
// モーダル操作: Googleフォーム入会申請の承認
// =============================================================================
function openApproveAppModal(appId) {
  const app = state.applications.find(a => a.id === appId);
  if (!app) return;

  state.activeApp = app;
  document.getElementById('approve-app-id').value = app.id;
  document.getElementById('approve-applicant-name').textContent = app.name;
  document.getElementById('approve-applicant-address').textContent = `住所: ${app.address}`;
  document.getElementById('approve-applicant-phone').textContent = `電話: ${app.phone}`;
  // 希望・備考情報のプレビュー表示
  const previewPreferred = document.getElementById('approve-applicant-preferred');
  if (previewPreferred) {
    const details = [];
    if (app.join_hope) details.push(`📅 入会希望: ${app.join_hope}`);
    if (app.circulation) details.push(`回覧方法: ${app.circulation === 'LINE' ? 'LINE配信' : '紙の回覧板'}`);
    if (app.phone_publish === '掲載不可') details.push('⚠️ 電話番号掲載: 不可');
    if (app.preferred_ban) details.push(`希望班: ${app.preferred_ban}`);
    previewPreferred.innerHTML = details.length > 0 ? details.join('<br>') : '特記事項なし';
  }

  // 次の会員IDを生成
  const nextId = getNextMemberId(state.members);
  document.getElementById('approve-new-id').value = nextId;

  // 各入力欄の初期値セット
  const banSelect = document.getElementById('approve-ban');
  if (app.preferred_ban && banSelect) {
    const matchedBan = BAN_LIST.find(b => app.preferred_ban.includes(b));
    if (matchedBan) banSelect.value = matchedBan;
  } else if (banSelect && BAN_LIST.length > 0) {
    banSelect.value = BAN_LIST[0];
  }

  const nameInput = document.getElementById('approve-name');
  if (nameInput) nameInput.value = app.name || '';

  const kanaInput = document.getElementById('approve-kana');
  if (kanaInput) kanaInput.value = app.kana || '';

  const phoneInput = document.getElementById('approve-phone');
  if (phoneInput) phoneInput.value = app.phone || '';

  const phone2Input = document.getElementById('approve-phone2');
  if (phone2Input) phone2Input.value = app.phone2 || '';

  const emailInput = document.getElementById('approve-email');
  if (emailInput) emailInput.value = app.email || '';

  const addressInput = document.getElementById('approve-address');
  if (addressInput) addressInput.value = app.address || '';

  // 希望回覧方法を初期セット
  const circSelect = document.getElementById('approve-circulation');
  if (circSelect) {
    circSelect.value = (app.circulation === 'LINE') ? 'LINE' : '紙';
  }

  const roleSelect = document.getElementById('approve-role');
  if (roleSelect) {
    roleSelect.value = ROLE_LIST.includes('一般会員') ? '一般会員' : (ROLE_LIST[0] || '一般会員');
  }

  const banLeaderSelect = document.getElementById('approve-ban-leader');
  if (banLeaderSelect) banLeaderSelect.value = 'なし';

  const feeSelect = document.getElementById('approve-fee');
  if (feeSelect) feeSelect.value = '未納';

  const statusSelect = document.getElementById('approve-status');
  if (statusSelect) statusSelect.value = '現役';

  const joinDateInput = document.getElementById('approve-join-date');
  if (joinDateInput) joinDateInput.value = formatCurrentDate();

  // 名簿用備考欄の初期値をセット（入会希望年月や電話番号掲載不可などを統合）
  const notesInput = document.getElementById('approve-notes');
  if (notesInput) {
    notesInput.value = app.notes || (app.join_hope ? `${app.join_hope} Googleフォームより入会` : `Googleフォーム(${app.id})より入会`);
  }

  document.getElementById('modal-approve').classList.add('active');
}

function closeApproveModal() {
  document.getElementById('modal-approve').classList.remove('active');
  state.activeApp = null;
}

// 承認実行
async function handleConfirmApprove() {
  if (!state.activeApp) return;

  const app = state.activeApp;
  const newMemberId = document.getElementById('approve-new-id').value;
  const assignedBan = document.getElementById('approve-ban').value;
  const name = (document.getElementById('approve-name')?.value || app.name).trim();
  const kana = (document.getElementById('approve-kana')?.value || app.kana || '').trim();
  const phone = (document.getElementById('approve-phone')?.value || app.phone || '').trim();
  const phone2 = (document.getElementById('approve-phone2')?.value || '').trim();
  const email = (document.getElementById('approve-email')?.value || app.email || '').trim();
  const address = (document.getElementById('approve-address')?.value || app.address || '').trim();

  if (!name || !phone || !address) {
    alert('氏名、電話番号1、住所は必須項目です。');
    return;
  }

  const initialRole = document.getElementById('approve-role').value;
  const initialBanLeader = (document.getElementById('approve-ban-leader') && document.getElementById('approve-ban-leader').value === '班長') ? '班長' : 'なし';
  const initialFee = document.getElementById('approve-fee').value;
  const initialCirculation = document.getElementById('approve-circulation').value || 'LINE';
  const initialStatus = document.getElementById('approve-status')?.value || '現役';
  const initialJoinDate = normalizeDateToYmd(document.getElementById('approve-join-date')?.value) || formatCurrentDate();
  const notes = document.getElementById('approve-notes').value.trim() || `Googleフォーム(${app.id})より入会`;

  const newMember = {
    id: newMemberId,
    ban: assignedBan,
    name: name,
    kana: kana,
    phone: formatPhoneNumber(phone),
    phone2: formatPhoneNumber(phone2),
    email: email,
    address: address,
    household_count: 1,
    family_members: '',
    role: initialRole,
    ban_leader: initialBanLeader,
    fee_status: initialFee,
    circulation: initialCirculation,
    support_needed: 'なし',
    join_date: initialJoinDate,
    status: initialStatus,
    notes: notes,
    updated_at: formatCurrentDateTime()
  };

  closeApproveModal();
  playTone('success');
  showToast(`🎉 ${name}様の入会を承認し、${assignedBan} (${newMemberId}) に登録しました！`, '✅');

  // ローカルステータス更新
  app.status = '承認済';
  app.processed_at = formatCurrentDateTime();
  state.members.unshift(newMember);

  renderAllViews();

  // バックグラウンド同期
  await api.approveApplication(app.id, newMember, (status, text) => {
    updateSyncStatus(status, text);
  });
}

// 申請の却下
async function handleRejectApp(appId) {
  const app = state.applications.find(a => a.id === appId);
  if (!app) return;

  const reason = prompt(`「${app.name}様」の申請を却下する理由を入力してください（任意）:`);
  if (reason === null) return; // キャンセル

  app.status = '却下';
  app.processed_at = formatCurrentDateTime();
  if (reason) app.notes = (app.notes ? app.notes + ' ' : '') + `[却下理由: ${reason}]`;

  playTone('delete');
  showToast('申請を却下にしました', '❌');
  renderApplicationsList();
  updatePendingBadges();

  await api.rejectApplication(appId, reason, (status, text) => {
    updateSyncStatus(status, text);
  });
}

// =============================================================================
// CSV エクスポート & インポート
// =============================================================================
function exportRosterToCsv() {
  const headers = [
    "会員ID", "班", "氏名", "フリガナ", "電話番号", "電話番号2", "メールアドレス",
    "住所", "世帯人数", "同居家族", "役員", "班長", "会費状況", "回覧方法", "要支援・見守り",
    "加入年月日", "会員状態", "備考"
  ];

  const rows = state.members.map(m => [
    `"${m.id || ''}"`,
    `"${m.ban || ''}"`,
    `"${m.name || ''}"`,
    `"${m.kana || ''}"`,
    `"${m.phone || ''}"`,
    `"${m.phone2 || ''}"`,
    `"${m.email || ''}"`,
    `"${m.address || ''}"`,
    m.household_count || 1,
    `"${(m.family_members || '').replace(/"/g, '""')}"`,
    `"${m.role || '一般会員'}"`,
    `"${m.ban_leader === '班長' ? '班長' : 'なし'}"`,
    `"${m.fee_status || '未納'}"`,
    `"${m.circulation || '紙'}"`,
    `"${m.support_needed || 'なし'}"`,
    `"${normalizeDateToYmd(m.join_date) || ''}"`,
    `"${m.status || '現役'}"`,
    `"${(m.notes || '').replace(/"/g, '""')}"`
  ]);

  const csvContent = "\uFEFF" + [headers.join(','), ...rows.map(r => r.join(','))].join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${api.getCommunityName()}_会員名簿_${formatCurrentDate()}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast('名簿CSVをダウンロードしました', '💾');
}

function importRosterFromCsv(file) {
  const reader = new FileReader();
  reader.onload = async (e) => {
    try {
      const text = e.target.result;
      const lines = text.split(/\r?\n/).filter(line => line.trim() !== '');
      if (lines.length <= 1) {
        alert('CSVデータが空かヘッダーのみです。');
        return;
      }

      // ヘッダー行の解析
      const headerCols = parseCsvLine(lines[0]).map(h => h.trim());
      const colMap = {};
      headerCols.forEach((h, idx) => colMap[h] = idx);

      const hasPhone2 = colMap['電話番号2'] !== undefined;
      const hasBanLeaderCol = colMap['班長'] !== undefined;
      const roleColKey = colMap['役員'] !== undefined ? '役員' : (colMap['役職'] !== undefined ? '役職' : '役員');
      const imported = [];

      for (let i = 1; i < lines.length; i++) {
        const row = parseCsvLine(lines[i]);
        if (!row) continue;
        const nameVal = colMap['氏名'] !== undefined ? row[colMap['氏名']] : row[2];
        if (!nameVal) continue; // 氏名がない行はスキップ

        function getCsvVal(key, fallbackIdx, def = '') {
          if (colMap[key] !== undefined && row[colMap[key]] !== undefined) {
            return row[colMap[key]];
          }
          if (fallbackIdx !== undefined && row[fallbackIdx] !== undefined) {
            return row[fallbackIdx];
          }
          return def;
        }

        const emailFallback = hasPhone2 ? 6 : 5;
        const addrFallback = hasPhone2 ? 7 : 6;
        const countFallback = hasPhone2 ? 8 : 7;
        const famFallback = hasPhone2 ? 9 : 8;
        const roleFallback = hasPhone2 ? 10 : 9;
        const feeFallback = hasPhone2 ? (hasBanLeaderCol ? 12 : 11) : 10;
        const circFallback = hasPhone2 ? (hasBanLeaderCol ? 13 : 12) : 11;
        const supFallback = hasPhone2 ? (hasBanLeaderCol ? 14 : 13) : 12;
        const joinFallback = hasPhone2 ? (hasBanLeaderCol ? 15 : 14) : 13;
        const statusFallback = hasPhone2 ? (hasBanLeaderCol ? 16 : 15) : 14;
        const notesFallback = hasPhone2 ? (hasBanLeaderCol ? 17 : 16) : 15;

        let rawRole = getCsvVal(roleColKey, roleFallback, '一般会員');
        let rawBanLeader = getCsvVal('班長', hasBanLeaderCol ? 11 : undefined, '');

        if (!rawBanLeader) {
          if (rawRole === '班長') {
            rawBanLeader = '班長';
            rawRole = '一般会員';
          } else {
            rawBanLeader = 'なし';
          }
        } else {
          rawBanLeader = rawBanLeader === '班長' ? '班長' : 'なし';
        }

        imported.push({
          id: getCsvVal('会員ID', 0) || getNextMemberId([...state.members, ...imported]),
          ban: getCsvVal('班', 1, '1班') || '1班',
          name: nameVal,
          kana: getCsvVal('フリガナ', 3, ''),
          phone: formatPhoneNumber(getCsvVal('電話番号', 4, '')),
          phone2: formatPhoneNumber(hasPhone2 ? getCsvVal('電話番号2', 5, '') : ''),
          email: getCsvVal('メールアドレス', emailFallback, ''),
          address: getCsvVal('住所', addrFallback, ''),
          household_count: parseInt(getCsvVal('世帯人数', countFallback, 1), 10) || 1,
          family_members: getCsvVal('同居家族', famFallback, ''),
          role: rawRole,
          ban_leader: rawBanLeader,
          fee_status: getCsvVal('会費状況', feeFallback, '未納'),
          circulation: getCsvVal('回覧方法', circFallback, '紙') === 'LINE' ? 'LINE' : '紙',
          support_needed: getCsvVal('要支援・見守り', supFallback, 'なし'),
          join_date: normalizeDateToYmd(getCsvVal('加入年月日', joinFallback, '')) || formatCurrentDate(),
          status: getCsvVal('会員状態', statusFallback, '現役'),
          notes: getCsvVal('備考', notesFallback, ''),
          updated_at: formatCurrentDateTime()
        });
      }

      if (imported.length > 0) {
        if (confirm(`${imported.length} 件の会員データをインポートしますか？\n既存の名簿データに追加されます。`)) {
          state.members = [...imported, ...state.members];
          api.setLocalMembers(state.members);
          renderAllViews();
          showToast(`${imported.length}件をインポートしました`, '📥');
        }
      }
    } catch (err) {
      alert('CSV読み込み中にエラーが発生しました: ' + err.message);
    }
  };
  reader.readAsText(file);
}

function parseCsvLine(text) {
  const result = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (inQuotes && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (c === ',' && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += c;
    }
  }
  result.push(cur.trim());
  return result;
}

// =============================================================================
// イベントリスナーの登録
// =============================================================================
function initEventListeners() {
  // ナビゲーションタブ
  document.querySelectorAll('[data-tab]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const tab = e.currentTarget.getAttribute('data-tab');
      switchTab(tab);
    });
  });

  // 同期インジケーター（クリックで手動再同期）
  const syncIndicator = document.getElementById('sync-indicator');
  if (syncIndicator) {
    syncIndicator.addEventListener('click', async () => {
      const gasUrl = api.getGasUrl();
      if (!gasUrl) {
        showToast('スプレッドシート（GAS URL）が未設定です。「⚙️ 設定」タブで連携を行ってください。', '⚠️');
        return;
      }
      showToast('スプレッドシートと再同期中...', '🔄');
      if (api.getPasscode()) {
        await loadData();
      } else {
        const pingRes = await api.testGasConnection(gasUrl);
        if (pingRes.success) {
          state.isSheetSynced = true;
          if (pingRes.settings) {
            applyBasicSettings(pingRes.settings);
          }
          state.members = [];
          state.applications = [];
          renderAllViews();
          updateSyncStatus('online', '同期完了');
          updateAuthUI();
          showToast('スプレッドシートの設定を読み込みました。「🔒 未認証」から合言葉を入力できます。', '✅');
        } else {
          updateSyncStatus('offline', '接続エラー');
          updateAuthUI();
        }
      }
    });
  }

  // 新規登録ボタン
  document.getElementById('btn-open-add-member').addEventListener('click', openAddMemberModal);

  // ヘルプボタン & モーダル
  const btnOpenHelp = document.getElementById('btn-open-help');
  const btnSettingsHelp = document.getElementById('btn-settings-open-help');
  const modalHelp = document.getElementById('modal-help');
  const btnCloseHelp = document.getElementById('btn-close-help-modal');
  const btnDoneHelp = document.getElementById('btn-done-help');

  [btnOpenHelp, btnSettingsHelp].forEach(btn => {
    if (btn && modalHelp) {
      btn.addEventListener('click', () => {
        modalHelp.classList.add('active');
      });
    }
  });
  [btnCloseHelp, btnDoneHelp].forEach(btn => {
    if (btn && modalHelp) {
      btn.addEventListener('click', () => {
        modalHelp.classList.remove('active');
      });
    }
  });

  // 検索入力 & クリア
  const searchInput = document.getElementById('member-search-input');
  const clearBtn = document.getElementById('btn-clear-search');

  searchInput.addEventListener('input', (e) => {
    state.searchKeyword = e.target.value;
    clearBtn.style.display = state.searchKeyword ? 'block' : 'none';
    renderMembersList();
  });

  clearBtn.addEventListener('click', () => {
    searchInput.value = '';
    state.searchKeyword = '';
    clearBtn.style.display = 'none';
    renderMembersList();
  });

  // ブロックフィルター
  const filterBlock = document.getElementById('filter-block');
  if (filterBlock) {
    filterBlock.addEventListener('change', () => {
      state.filters.block = filterBlock.value;
      updateFilterBanDropdown();
      renderMembersList();
    });
  }

  // フィルター
  ['filter-ban', 'filter-role', 'filter-ban-leader', 'filter-fee', 'filter-circulation', 'filter-status'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', () => {
      state.filters.ban = document.getElementById('filter-ban').value;
      state.filters.role = document.getElementById('filter-role').value;
      const banLeaderEl = document.getElementById('filter-ban-leader');
      if (banLeaderEl) state.filters.ban_leader = banLeaderEl.value;
      state.filters.fee = document.getElementById('filter-fee').value;
      state.filters.circulation = document.getElementById('filter-circulation').value;
      state.filters.status = document.getElementById('filter-status').value;
      renderMembersList();
    });
  });

  // 並び順セレクトボックス
  const memberSortSelect = document.getElementById('member-sort-select');
  if (memberSortSelect) {
    memberSortSelect.value = state.memberSortOrder || 'ban_id';
    memberSortSelect.addEventListener('change', () => {
      state.memberSortOrder = memberSortSelect.value || 'ban_id';
      renderMembersList();
    });
  }

  // 絞り込みトグルボタン（＋ / －）
  const btnToggleFilters = document.getElementById('btn-toggle-filters');
  if (btnToggleFilters) {
    btnToggleFilters.addEventListener('click', () => {
      toggleFilterPills();
    });
  }

  // 絞り込み全リセットボタン
  const btnResetFilters = document.getElementById('btn-reset-filters');
  if (btnResetFilters) {
    btnResetFilters.addEventListener('click', () => {
      resetAllFilters();
    });
  }

  // 条件チップの「×」クリックで個別解除
  const activeFiltersSummary = document.getElementById('active-filters-summary');
  if (activeFiltersSummary) {
    activeFiltersSummary.addEventListener('click', (e) => {
      const btn = e.target.closest('.active-filter-chip-remove');
      if (!btn) return;
      const filterKey = btn.getAttribute('data-filter-key');
      if (!filterKey) return;

      state.filters[filterKey] = 'all';
      if (filterKey === 'block') {
        const elBlock = document.getElementById('filter-block');
        if (elBlock) elBlock.value = 'all';
        updateFilterBanDropdown();
      } else {
        const el = document.getElementById(`filter-${filterKey.replace('_', '-')}`);
        if (el) el.value = 'all';
      }
      renderMembersList();
    });
  }

  // 表示切り替えボタン（カード / テーブル）
  const btnCards = document.getElementById('btn-view-cards');
  const btnTable = document.getElementById('btn-view-table');
  if (btnCards) btnCards.addEventListener('click', () => setMemberViewMode('cards'));
  if (btnTable) btnTable.addEventListener('click', () => setMemberViewMode('table'));

  // 申請フィルターボタン
  document.getElementById('btn-app-filter-pending').addEventListener('click', (e) => {
    e.target.classList.add('primary');
    document.getElementById('btn-app-filter-all').classList.remove('primary');
    state.appFilter = 'pending';
    renderApplicationsList();
  });

  document.getElementById('btn-app-filter-all').addEventListener('click', (e) => {
    e.target.classList.add('primary');
    document.getElementById('btn-app-filter-pending').classList.remove('primary');
    state.appFilter = 'all';
    renderApplicationsList();
  });

  // 会費班セレクト
  document.getElementById('fee-ban-select').addEventListener('change', (e) => {
    state.currentFeeBan = e.target.value;
    renderFeeCollection();
  });

  // モーダルイベント
  document.getElementById('btn-close-member-modal').addEventListener('click', closeMemberModal);
  document.getElementById('btn-cancel-member-modal').addEventListener('click', closeMemberModal);
  document.getElementById('btn-save-member').addEventListener('click', handleSaveMember);
  document.getElementById('btn-delete-member').addEventListener('click', handleDeleteMember);

  document.getElementById('btn-close-approve-modal').addEventListener('click', closeApproveModal);
  document.getElementById('btn-cancel-approve').addEventListener('click', closeApproveModal);
  document.getElementById('btn-confirm-approve').addEventListener('click', handleConfirmApprove);

  // 設定タブ
  document.getElementById('btn-save-community-name').addEventListener('click', async () => {
    const val = document.getElementById('setting-community-name').value.trim();
    if (val) {
      const res = await api.saveSettings({ communityName: val }, (status, text) => {
        updateSyncStatus(status, text);
      });
      updateCommunityTitleDisplay();
      if (res && res.localOnly) {
        showToast('自治会名を保存しました', '🏠');
      } else {
        showToast('自治会名を保存し、スプレッドシートと同期しました！', '☁️');
      }
    }
  });

  const settingGasInput = document.getElementById('setting-gas-url');
  settingGasInput.value = api.getGasUrl();

  document.getElementById('btn-save-gas-url').addEventListener('click', async () => {
    const url = settingGasInput.value.trim();
    if (!url) {
      alert('URLを入力してください');
      return;
    }
    showToast('GAS接続テストを実行中...', '🔄');
    updateSyncStatus('syncing', '接続テスト中...');
    const res = await api.testGasConnection(url);
    if (res.success) {
      api.setGasUrl(url);
      state.isSheetSynced = true;
      updateSyncStatus('online', '同期完了');

      // スプレッドシートから基本設定（自治会名・ブロック・役職）を読み込み画面に反映
      if (res.settings) {
        applyBasicSettings(res.settings);
      }

      if (!api.getPasscode()) {
        // 未認証時: 承認画面は自動起動せず、名簿・申請は空のまま保持
        state.members = [];
        state.applications = [];
        renderAllViews();
        updateAuthUI();
        if (res.settings) {
          showToast(`「${res.settings.communityName || '自治会'}」の基本設定を先行読み込みしました！`, '✅');
        } else {
          showToast('⚠️ GASが旧バージョンのため基本設定を取得できませんでした。Code.jsの再デプロイを行ってください。', '⚠️');
          alert('【重要】スプレッドシートとの通信には成功しましたが、Google Apps Script側が旧バージョンのため、自治会名やブロック設定などの基本設定を受信できませんでした。\n\nスプレッドシートの「拡張機能」>「Apps Script」を開き、最新のCode.jsを貼り付けて「デプロイ」>「デプロイを管理」> 鉛筆マーク >「新バージョン」として再デプロイしてください。');
        }
        showToast('名簿データを閲覧・管理するには、右上の「🔒 未認証」から合言葉を入力してください。', '🔑');
      } else {
        showToast('スプレッドシートへの接続・同期に成功しました！', '✅');
        await loadData();
      }
    } else {
      state.isSheetSynced = false;
      updateSyncStatus('offline', '接続エラー');
      updateAuthUI();
      alert(`接続テストに失敗しました。\nエラー: ${res.error}\n\n【確認点】\n1. デプロイ時に「アクセスできるユーザー: 全員」を選択していますか？\n2. URL末尾が「/exec」になっていますか？`);
    }
  });

  document.getElementById('btn-clear-gas-url').addEventListener('click', () => {
    if (confirm('GAS URLの設定を解除し、ローカルモード（スタンドアロン）に戻しますか？')) {
      api.setGasUrl('');
      state.isSheetSynced = false;
      settingGasInput.value = '';
      updateSyncStatus('local', 'ローカルモード');
      updateAuthUI();
      showToast('ローカルモードに切り替えました', '💻');
    }
  });

  // 印刷ボタン（名簿一覧）
  document.getElementById('btn-print-roster').addEventListener('click', () => {
    switchTab('tab-members');
    setTimeout(() => {
      window.print();
    }, 300);
  });

  // 帳票印刷タブ: 1ページ自動収束（オートスケーリング）
  function fitReportToSinglePage() {
    const container = document.getElementById('report-paper-container');
    if (!container) return;
    container.style.zoom = '';
    const maxAllowedHeight = 1010;

    // 複数ページ帳票（班名簿など）の場合は班ページ単位で1ページ収束
    if (container.classList.contains('multi-page-report')) {
      document.body.classList.add('printing-multi-page-report');
      container.querySelectorAll('.report-ban-page').forEach(page => {
        page.style.zoom = '';
        const h = page.scrollHeight;
        if (h > maxAllowedHeight) {
          const scale = Math.floor((maxAllowedHeight / h) * 100) / 100;
          if (scale < 1 && scale >= 0.5) {
            page.style.zoom = scale;
          }
        }
      });
      return;
    }

    document.body.classList.remove('printing-multi-page-report');
    const currentHeight = container.scrollHeight;
    if (currentHeight > maxAllowedHeight) {
      const scale = Math.floor((maxAllowedHeight / currentHeight) * 100) / 100;
      if (scale < 1 && scale >= 0.5) {
        container.style.zoom = scale;
      }
    }
  }

  function resetReportFit() {
    const container = document.getElementById('report-paper-container');
    if (container) {
      container.style.zoom = '';
      container.querySelectorAll('.report-ban-page').forEach(page => {
        page.style.zoom = '';
      });
    }
    document.body.classList.remove('printing-multi-page-report');
  }

  // 帳票印刷タブ: 印刷ボタン（A4縦帳票）
  const btnPrintActiveReport = document.getElementById('btn-print-active-report');
  if (btnPrintActiveReport) {
    btnPrintActiveReport.addEventListener('click', () => {
      document.body.classList.add('printing-report');
      fitReportToSinglePage();
      setTimeout(() => {
        window.print();
        setTimeout(() => {
          resetReportFit();
          document.body.classList.remove('printing-report');
        }, 500);
      }, 50);
    });
  }

  // ブラウザ標準のショートカット（Ctrl+P）でも自動フィット連動
  window.addEventListener('beforeprint', () => {
    const activeTab = document.querySelector('.tab-content.active');
    if (activeTab && activeTab.id === 'tab-reports') {
      document.body.classList.add('printing-report');
      fitReportToSinglePage();
    }
  });

  window.addEventListener('afterprint', () => {
    resetReportFit();
    document.body.classList.remove('printing-report');
  });

  // 帳票印刷タブ: パラメータ変更・帳票切り替え
  ['report-select-type', 'report-param-year', 'report-param-date'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('input', renderReportsTab);
    el.addEventListener('change', renderReportsTab);
  });

  // CSV
  document.getElementById('btn-export-csv').addEventListener('click', exportRosterToCsv);
  document.getElementById('input-import-csv').addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) {
      importRosterFromCsv(e.target.files[0]);
      e.target.value = '';
    }
  });

  // ブロック設定: 新規ブロック追加
  const btnAddBlock = document.getElementById('btn-add-block');
  if (btnAddBlock) {
    btnAddBlock.addEventListener('click', () => {
      if (!state.editingBlocks) {
        state.editingBlocks = JSON.parse(JSON.stringify(getBlockConfig()));
      }
      syncEditingBlockNamesFromDom();
      const newNum = state.editingBlocks.length + 1;
      state.editingBlocks.push({
        id: `blk-${Date.now()}`,
        name: `${newNum}ブロック`,
        bans: []
      });
      renderBlockSettings();
      setTimeout(() => {
        const lastInput = document.querySelector(`.input-add-ban[data-block-idx="${state.editingBlocks.length - 1}"]`);
        if (lastInput) lastInput.focus();
      }, 50);
    });
  }

  // ブロック設定: 保存
  const btnSaveBlocks = document.getElementById('btn-save-blocks');
  if (btnSaveBlocks) {
    btnSaveBlocks.addEventListener('click', async () => {
      if (!api.isAdmin()) {
        alert('ブロック・班設定の変更には管理者権限が必要です。');
        return;
      }
      syncEditingBlockNamesFromDom();
      if (!state.editingBlocks || state.editingBlocks.length === 0) {
        alert('ブロックが1つもありません。最低1つのブロックを設定してください。');
        return;
      }
      btnSaveBlocks.disabled = true;
      btnSaveBlocks.textContent = '保存中...';
      const res = await api.saveSettings({ blocks: state.editingBlocks }, (status, text) => {
        updateSyncStatus(status, text);
      });
      btnSaveBlocks.disabled = false;
      btnSaveBlocks.innerHTML = '<span>💾</span> ブロック・班の設定を保存';
      populateBlockAndBanDropdowns();
      renderAllViews();
      playTone('success');
      if (res && res.localOnly) {
        showToast('ブロック・班の設定を保存しました！', '💾');
      } else {
        showToast('ブロック・班の設定を保存し、スプレッドシートと同期しました！', '☁️');
      }
    });
  }

  // ブロック設定: デフォルトに戻す
  const btnResetBlocks = document.getElementById('btn-reset-blocks');
  if (btnResetBlocks) {
    btnResetBlocks.addEventListener('click', async () => {
      if (confirm('ブロックと班の編成を初期設定（1〜5ブロック）に戻しますか？\n（スプレッドシート側の設定も初期状態に更新されます）')) {
        state.editingBlocks = JSON.parse(JSON.stringify(DEFAULT_BLOCK_CONFIG));
        await api.saveSettings({ blocks: state.editingBlocks }, (status, text) => {
          updateSyncStatus(status, text);
        });
        renderBlockSettings();
        populateBlockAndBanDropdowns();
        renderAllViews();
        playTone('toggle');
        showToast('ブロック・班の設定を初期状態に戻しました', '🔄');
      }
    });
  }

  // ブロック設定コンテナ内の委任イベント（班削除、ブロック削除、班追加）
  const blockSettingsContainer = document.getElementById('block-settings-container');
  if (blockSettingsContainer) {
    blockSettingsContainer.addEventListener('click', (e) => {
      const target = e.target.closest('[data-action]');
      if (!target) return;

      const action = target.getAttribute('data-action');
      const blkIdx = parseInt(target.getAttribute('data-block-idx'), 10);
      if (isNaN(blkIdx) || !state.editingBlocks || !state.editingBlocks[blkIdx]) return;

      syncEditingBlockNamesFromDom();

      if (action === 'remove-ban') {
        const banIdx = parseInt(target.getAttribute('data-ban-idx'), 10);
        if (!isNaN(banIdx)) {
          state.editingBlocks[blkIdx].bans.splice(banIdx, 1);
          renderBlockSettings();
        }
      } else if (action === 'remove-block') {
        const blk = state.editingBlocks[blkIdx];
        if (blk.bans && blk.bans.length > 0) {
          if (!confirm(`「${blk.name}」には ${blk.bans.length} 個の班が含まれています。本当に削除しますか？`)) {
            return;
          }
        }
        state.editingBlocks.splice(blkIdx, 1);
        renderBlockSettings();
      } else if (action === 'add-ban') {
        handleAddBanToBlock(blkIdx);
      }
    });

    // Enterキー押下で班追加
    blockSettingsContainer.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.classList.contains('input-add-ban')) {
        e.preventDefault();
        const blkIdx = parseInt(e.target.getAttribute('data-block-idx'), 10);
        if (!isNaN(blkIdx)) {
          syncEditingBlockNamesFromDom();
          handleAddBanToBlock(blkIdx);
        }
      }
    });
  }

  // 役職設定: 新規役職追加
  const btnAddRole = document.getElementById('btn-add-role');
  const inputAddRole = document.getElementById('input-add-role');
  if (btnAddRole) {
    btnAddRole.addEventListener('click', handleAddRole);
  }
  if (inputAddRole) {
    inputAddRole.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleAddRole();
      }
    });
  }

  // 役職設定: チップ内削除クリック
  const roleChipsContainer = document.getElementById('role-chips-container');
  if (roleChipsContainer) {
    roleChipsContainer.addEventListener('click', (e) => {
      const target = e.target.closest('[data-action="remove-role"]');
      if (!target) return;
      const idx = parseInt(target.getAttribute('data-role-idx'), 10);
      if (!isNaN(idx)) {
        handleRemoveRole(idx);
      }
    });
  }

  // 役職設定: 保存
  const btnSaveRoles = document.getElementById('btn-save-roles');
  if (btnSaveRoles) {
    btnSaveRoles.addEventListener('click', handleSaveRoles);
  }

  // 役職設定: デフォルトに戻す
  const btnResetRoles = document.getElementById('btn-reset-roles');
  if (btnResetRoles) {
    btnResetRoles.addEventListener('click', handleResetRoles);
  }

  // 班別回覧配布設定: 保存
  const btnSaveCirc = document.getElementById('btn-save-circulation-config');
  if (btnSaveCirc) {
    btnSaveCirc.addEventListener('click', handleSaveCirculationConfig);
  }

  // 班別回覧配布設定: 名簿から自動反映
  const btnAutofillCirc = document.getElementById('btn-autofill-circulation-config');
  if (btnAutofillCirc) {
    btnAutofillCirc.addEventListener('click', handleAutofillCirculationConfig);
  }

  // 班別回覧配布設定: 入力変更時の合計自動計算
  const circContainer = document.getElementById('circulation-settings-container');
  if (circContainer) {
    circContainer.addEventListener('input', (e) => {
      if (e.target && e.target.classList.contains('circ-input')) {
        updateCirculationTotals();
      }
    });
  }

  // コンビニ収納CSV設定: 保存
  const btnSaveConv = document.getElementById('btn-save-convenience-config');
  if (btnSaveConv) {
    btnSaveConv.addEventListener('click', handleSaveConvenienceConfig);
  }

  // 会費タブ: コンビニ収納CSV出力モーダル
  const btnOpenConvCsv = document.getElementById('btn-open-convenience-csv');
  if (btnOpenConvCsv) {
    btnOpenConvCsv.addEventListener('click', openConvenienceCsvModal);
  }
  const btnCloseConvCsv = document.getElementById('btn-close-convenience-csv-modal');
  if (btnCloseConvCsv) {
    btnCloseConvCsv.addEventListener('click', closeConvenienceCsvModal);
  }
  const btnCancelConvCsv = document.getElementById('btn-cancel-convenience-csv');
  if (btnCancelConvCsv) {
    btnCancelConvCsv.addEventListener('click', closeConvenienceCsvModal);
  }
  const modalConvCsv = document.getElementById('modal-convenience-csv');
  if (modalConvCsv) {
    modalConvCsv.addEventListener('click', (e) => {
      if (e.target === modalConvCsv) closeConvenienceCsvModal();
    });
  }
  const inputConvExportDueDate = document.getElementById('conv-export-due-date');
  if (inputConvExportDueDate) {
    inputConvExportDueDate.addEventListener('input', updateConvenienceDueDatePreview);
    inputConvExportDueDate.addEventListener('change', updateConvenienceDueDatePreview);
  }
  const btnGotoConvSettings = document.getElementById('btn-goto-convenience-settings');
  if (btnGotoConvSettings) {
    btnGotoConvSettings.addEventListener('click', () => {
      closeConvenienceCsvModal();
      switchTab('tab-admin');
      setTimeout(() => {
        const sec = document.getElementById('section-convenience-settings');
        if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100);
    });
  }
  const btnDownloadConvCsv = document.getElementById('btn-download-convenience-csv');
  if (btnDownloadConvCsv) {
    btnDownloadConvCsv.addEventListener('click', exportConvenienceCsv);
  }

  // サンプルリセット
  document.getElementById('btn-reset-sample').addEventListener('click', () => {
    if (confirm('ローカルの名簿データを初期サンプルデータにリセットしますか？')) {
      api.resetToSampleData();
      loadData();
      showToast('初期サンプルデータにリセットしました', '🔄');
    }
  });
}

// =============================================================================
// ブロック・班管理設定 ロジック
// =============================================================================

// DOMの入力欄からブロック名を同期
function syncEditingBlockNamesFromDom() {
  if (!state.editingBlocks) return;
  document.querySelectorAll('.block-name-input').forEach(input => {
    const idx = parseInt(input.getAttribute('data-block-idx'), 10);
    if (!isNaN(idx) && state.editingBlocks[idx]) {
      const val = input.value.trim();
      state.editingBlocks[idx].name = val || `${idx + 1}ブロック`;
    }
  });
}

// 班の追加処理
function handleAddBanToBlock(blkIdx) {
  if (!state.editingBlocks || !state.editingBlocks[blkIdx]) return;
  const input = document.querySelector(`.input-add-ban[data-block-idx="${blkIdx}"]`);
  if (!input) return;

  const val = input.value.trim();
  if (!val) return;

  // 全ブロック内での重複チェック
  const allCurrentBans = getAllBansFromBlocks(state.editingBlocks);
  if (allCurrentBans.includes(val)) {
    alert(`「${val}」は既に登録されています。別の班名を入力してください。`);
    input.focus();
    return;
  }

  if (!state.editingBlocks[blkIdx].bans) {
    state.editingBlocks[blkIdx].bans = [];
  }
  state.editingBlocks[blkIdx].bans.push(val);
  renderBlockSettings();

  setTimeout(() => {
    const nextInput = document.querySelector(`.input-add-ban[data-block-idx="${blkIdx}"]`);
    if (nextInput) nextInput.focus();
  }, 50);
}

// ブロック・班設定UIのレンダリング
function renderBlockSettings() {
  if (!state.editingBlocks) {
    state.editingBlocks = JSON.parse(JSON.stringify(getBlockConfig()));
  }

  const container = document.getElementById('block-settings-container');
  if (!container) return;

  if (state.editingBlocks.length === 0) {
    container.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 24px; color: var(--text-muted); background: #ffffff; border-radius: var(--radius-md); border: 1px dashed var(--border-color);">
        ブロックが登録されていません。「＋ 新しいブロックを追加」を押して作成してください。
      </div>
    `;
    return;
  }

  container.innerHTML = state.editingBlocks.map((blk, blkIdx) => {
    const bansHtml = (blk.bans || []).map((ban, banIdx) => `
      <span class="ban-chip">
        <span>${escapeHtml(ban)}</span>
        <button type="button" class="ban-chip-remove" data-action="remove-ban" data-block-idx="${blkIdx}" data-ban-idx="${banIdx}" title="班を削除">×</button>
      </span>
    `).join('');

    return `
      <div class="block-config-card" data-block-idx="${blkIdx}">
        <div class="block-config-header">
          <input type="text" class="block-name-input" data-block-idx="${blkIdx}" value="${escapeHtml(blk.name)}" placeholder="ブロック名">
          <button type="button" class="btn-remove-block" data-action="remove-block" data-block-idx="${blkIdx}" title="ブロックを削除">🗑️</button>
        </div>

        <div class="ban-chips-container">
          ${bansHtml || '<span style="font-size: 0.75rem; color: var(--text-light); padding: 4px 0;">班が登録されていません</span>'}
        </div>

        <div class="block-add-ban-row">
          <input type="text" class="input-add-ban" data-block-idx="${blkIdx}" placeholder="新しい班名 (例: ${blkIdx + 1}-1班)">
          <button type="button" class="btn-add-ban" data-action="add-ban" data-block-idx="${blkIdx}">＋ 追加</button>
        </div>
      </div>
    `;
  }).join('');
}

// =============================================================================
// 役職マスタ管理設定 ロジック
// =============================================================================

function renderRoleSettings() {
  if (!state.editingRoles) {
    state.editingRoles = [...getRoleConfig()];
  }

  const container = document.getElementById('role-chips-container');
  if (!container) return;

  if (state.editingRoles.length === 0) {
    container.innerHTML = `
      <span style="font-size: 0.82rem; color: var(--text-muted); padding: 6px;">
        役職が登録されていません。「＋ 役職を追加」から登録してください。
      </span>
    `;
    return;
  }

  container.innerHTML = state.editingRoles.map((role, idx) => {
    const isGeneral = role === '一般会員';
    const removeBtn = isGeneral
      ? ''
      : `<button type="button" class="role-chip-remove" data-action="remove-role" data-role-idx="${idx}" title="役職を削除">×</button>`;

    return `
      <span class="role-chip ${isGeneral ? 'primary-role' : ''}">
        <span>${escapeHtml(role)}</span>
        ${removeBtn}
      </span>
    `;
  }).join('');
}

function handleAddRole() {
  if (!state.editingRoles) {
    state.editingRoles = [...getRoleConfig()];
  }

  const input = document.getElementById('input-add-role');
  if (!input) return;

  const val = input.value.trim();
  if (!val) return;

  if (state.editingRoles.includes(val)) {
    alert(`「${val}」は既に登録されています。別の役職名を入力してください。`);
    input.focus();
    return;
  }

  state.editingRoles.push(val);
  input.value = '';
  renderRoleSettings();

  setTimeout(() => {
    input.focus();
  }, 50);
}

function handleRemoveRole(idx) {
  if (!state.editingRoles || !state.editingRoles[idx]) return;
  const roleName = state.editingRoles[idx];

  // 名簿内にこの役職を持つ会員がいるか確認
  const assignedCount = state.members.filter(m => m.role === roleName).length;
  if (assignedCount > 0) {
    if (!confirm(`現在 ${assignedCount} 名の会員が「${roleName}」に設定されています。\n役職リストから削除してもよろしいですか？（既存の会員データは維持されます）`)) {
      return;
    }
  }

  state.editingRoles.splice(idx, 1);
  renderRoleSettings();
}

async function handleSaveRoles() {
  if (!api.isAdmin()) {
    alert('役員マスタ設定の変更には管理者権限が必要です。');
    return;
  }
  if (!state.editingRoles || state.editingRoles.length === 0) {
    alert('役職が1つもありません。最低1つの役職を設定してください。');
    return;
  }

  const btn = document.getElementById('btn-save-roles');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '保存中...';
  }

  const res = await api.saveSettings({ roles: state.editingRoles }, (status, text) => {
    updateSyncStatus(status, text);
  });

  if (btn) {
    btn.disabled = false;
    btn.innerHTML = '<span>💾</span> 役職マスタ設定を保存';
  }

  populateRoleDropdowns();
  renderAllViews();
  playTone('success');
  if (res && res.localOnly) {
    showToast('役職マスタ設定を保存しました！', '💾');
  } else {
    showToast('役職マスタ設定を保存し、スプレッドシートと同期しました！', '☁️');
  }
}

async function handleResetRoles() {
  if (confirm('役職マスタを初期設定に戻しますか？\n（スプレッドシート側の設定も初期状態に更新されます）')) {
    state.editingRoles = [...DEFAULT_ROLE_LIST];
    await api.saveSettings({ roles: state.editingRoles }, (status, text) => {
      updateSyncStatus(status, text);
    });
    renderRoleSettings();
    populateRoleDropdowns();
    renderAllViews();
    playTone('toggle');
    showToast('役職マスタを初期設定に戻しました', '🔄');
  }
}

// XSS対策用エスケープ
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// =============================================================================
// 班別 回覧配布設定 ロジック
// =============================================================================

function renderCirculationSettings() {
  const container = document.getElementById('circulation-settings-container');
  if (!container) return;

  const blockConfig = typeof getBlockConfig === 'function' ? getBlockConfig() : [];

  // 名簿データ: state.members またはローカルストレージのキャッシュから取得
  let members = state.members;
  if (!Array.isArray(members) || members.length === 0) {
    if (typeof api !== 'undefined' && typeof api.getLocalMembers === 'function') {
      members = api.getLocalMembers() || [];
      if (members.length > 0 && (!state.members || state.members.length === 0)) {
        state.members = members;
      }
    } else {
      members = [];
    }
  }

  const circConfig = state.circulationConfig || (typeof api !== 'undefined' && typeof api.getLocalCirculationConfig === 'function' ? api.getLocalCirculationConfig() : {}) || {};

  // ブロック設定を昇順ソート
  const sortedBlocks = [...blockConfig].sort((a, b) => {
    return (a.name || '').localeCompare(b.name || '', 'ja', { numeric: true });
  });

  if (sortedBlocks.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 20px; color: var(--text-muted); background: #ffffff; border-radius: var(--radius-md); border: 1px dashed var(--border-color);">
        ブロック・班が設定されていません。上の「ブロック・班の設定」でブロックと班を追加してください。
      </div>
    `;
    return;
  }

  let tableRowsHtml = '';
  let totalBans = 0;
  let totalRosterMembers = 0;
  let totalNormal = 0;
  let totalAll = 0;

  sortedBlocks.forEach((block, blkIdx) => {
    const rawBans = block.bans || [];
    const sortedBans = [...rawBans].sort((a, b) => {
      return (a || '').localeCompare(b || '', 'ja', { numeric: true });
    });
    const banCount = sortedBans.length;

    if (banCount === 0) {
      tableRowsHtml += `
        <tr>
          <td class="cell-center" style="font-weight: 700; background: #fafafa;">${escapeHtml(block.name || `ブロック${blkIdx + 1}`)}</td>
          <td class="cell-center" colspan="4" style="color: var(--text-light); font-size: 0.82rem;">班が登録されていません</td>
        </tr>
      `;
      return;
    }

    sortedBans.forEach((banName, bIdx) => {
      totalBans++;
      // 名簿一覧に登録されている会員情報を班ごとに集計（表記揺れ・現役判定対応）
      const banActiveMembers = members.filter(m => isBanMatching(m.ban, banName) && isMemberActive(m));
      const activeCount = banActiveMembers.length;
      const calcPaper = banActiveMembers.filter(m => {
        const c = String(m.circulation || '紙').trim();
        return c !== 'LINE';
      }).length;
      const calcLine = banActiveMembers.filter(m => {
        const c = String(m.circulation || '紙').trim();
        return c === 'LINE';
      }).length;

      totalRosterMembers += activeCount;

      const banCfg = circConfig[banName] || {};
      const normalVal = (banCfg.normalCount !== undefined && banCfg.normalCount !== null)
        ? banCfg.normalCount
        : (activeCount > 0 ? 1 : 0);
      const allVal = (banCfg.allHouseholdCount !== undefined && banCfg.allHouseholdCount !== null)
        ? banCfg.allHouseholdCount
        : activeCount;

      totalNormal += Number(normalVal) || 0;
      totalAll += Number(allVal) || 0;

      const blockTd = bIdx === 0
        ? `<td class="cell-center" rowspan="${banCount}" style="font-weight: 700; background: #fafafa; border-right: 2px solid var(--border-color);">${escapeHtml(block.name || `ブロック${blkIdx + 1}`)}</td>`
        : '';

      tableRowsHtml += `
        <tr data-ban="${escapeHtml(banName)}">
          ${blockTd}
          <td class="cell-center" style="font-weight: 600;">${escapeHtml(banName)}</td>
          <td class="cell-center" style="font-size: 0.85rem; color: var(--text-color);">
            <strong style="font-size: 0.95rem; color: var(--primary);">${activeCount}</strong>世帯
            <span style="color: var(--text-muted); font-size: 0.75rem;">(紙${calcPaper} / LINE${calcLine})</span>
          </td>
          <td class="cell-center">
            <input type="number" min="0" class="circ-input" data-ban="${escapeHtml(banName)}" data-field="normalCount" value="${escapeHtml(String(normalVal))}">
          </td>
          <td class="cell-center">
            <input type="number" min="0" class="circ-input" data-ban="${escapeHtml(banName)}" data-field="allHouseholdCount" value="${escapeHtml(String(allVal))}">
          </td>
        </tr>
      `;
    });
  });

  container.innerHTML = `
    <table class="circ-settings-table">
      <thead>
        <tr>
          <th style="width: 18%;">ブロック</th>
          <th style="width: 16%;">班名</th>
          <th style="width: 26%;">現役世帯数 (名簿参考)</th>
          <th style="width: 20%;">通常時回覧板配布<br><span style="font-size:0.75rem; font-weight:normal;">(部数)</span></th>
          <th style="width: 20%;">全世帯回覧時配布<br><span style="font-size:0.75rem; font-weight:normal;">(部数)</span></th>
        </tr>
      </thead>
      <tbody>
        ${tableRowsHtml}
      </tbody>
      <tfoot>
        <tr class="total-row">
          <td class="cell-center" colspan="2">合計 (${totalBans}班)</td>
          <td class="cell-center" style="font-size: 0.88rem; font-weight: 700; color: var(--primary);">${totalRosterMembers}世帯</td>
          <td class="cell-center" id="circ-total-normal" style="color: var(--primary); font-weight: 700;">${totalNormal} 部</td>
          <td class="cell-center" id="circ-total-all" style="color: var(--primary); font-weight: 700;">${totalAll} 部</td>
        </tr>
      </tfoot>
    </table>
  `;
}

function updateCirculationTotals() {
  const container = document.getElementById('circulation-settings-container');
  if (!container) return;

  let totalNormal = 0;
  let totalAll = 0;

  container.querySelectorAll('.circ-input[data-field="normalCount"]').forEach(inp => {
    totalNormal += parseInt(inp.value, 10) || 0;
  });
  container.querySelectorAll('.circ-input[data-field="allHouseholdCount"]').forEach(inp => {
    totalAll += parseInt(inp.value, 10) || 0;
  });

  const elNormal = document.getElementById('circ-total-normal');
  const elAll = document.getElementById('circ-total-all');

  if (elNormal) elNormal.textContent = `${totalNormal} 部`;
  if (elAll) elAll.textContent = `${totalAll} 部`;
}

function handleAutofillCirculationConfig() {
  const blockConfig = typeof getBlockConfig === 'function' ? getBlockConfig() : [];
  let members = state.members;
  if (!Array.isArray(members) || members.length === 0) {
    if (typeof api !== 'undefined' && typeof api.getLocalMembers === 'function') {
      members = api.getLocalMembers() || [];
    } else {
      members = [];
    }
  }
  const container = document.getElementById('circulation-settings-container');
  if (!container) return;

  let count = 0;
  blockConfig.forEach(block => {
    (block.bans || []).forEach(banName => {
      const banActiveMembers = members.filter(m => isBanMatching(m.ban, banName) && isMemberActive(m));
      const activeCount = banActiveMembers.length;
      const normalCount = activeCount > 0 ? 1 : 0;
      const allHouseholdCount = activeCount;

      const nInput = container.querySelector(`.circ-input[data-ban="${banName}"][data-field="normalCount"]`);
      const aInput = container.querySelector(`.circ-input[data-ban="${banName}"][data-field="allHouseholdCount"]`);

      if (nInput) nInput.value = normalCount;
      if (aInput) aInput.value = allHouseholdCount;
      count++;
    });
  });

  updateCirculationTotals();
  playTone('toggle');
  showToast(`名簿データから ${count} 班の数値を自動計算して入力欄に反映しました。「保存」ボタンで確定してください`, '🔄');
}

async function handleSaveCirculationConfig() {
  if (!api.isAdmin()) {
    alert('回覧配布設定の変更には管理者権限が必要です。');
    return;
  }
  const container = document.getElementById('circulation-settings-container');
  if (!container) return;

  const inputs = container.querySelectorAll('.circ-input');
  const newConfig = {};
  inputs.forEach(inp => {
    const ban = inp.getAttribute('data-ban');
    const field = inp.getAttribute('data-field');
    if (!ban || !field) return;
    if (!newConfig[ban]) newConfig[ban] = {};
    const val = inp.value.trim();
    newConfig[ban][field] = val === '' ? 0 : parseInt(val, 10) || 0;
  });

  const btn = document.getElementById('btn-save-circulation-config');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '保存中...';
  }

  const res = await api.saveSettings({ circulationConfig: newConfig }, (status, text) => {
    updateSyncStatus(status, text);
  });

  state.circulationConfig = newConfig;

  if (btn) {
    btn.disabled = false;
    btn.innerHTML = '💾 回覧配布設定を保存';
  }

  playTone('success');
  if (res && res.localOnly) {
    showToast('班別回覧配布設定を保存しました！', '💾');
  } else {
    showToast('班別回覧配布設定を保存し、スプレッドシートと同期しました！', '☁️');
  }
}

// =============================================================================
// 役員合言葉認証 & 権限管理
// =============================================================================

function initAuthFeature() {
  // APIからの認証要求ハンドラ
  api.onAuthRequired = (reason) => {
    openAuthModal(reason || '合言葉（パスコード）の入力が必要です');
  };

  // ヘッダーの権限バッジクリック
  const btnAuthStatus = document.getElementById('btn-auth-status');
  if (btnAuthStatus) {
    btnAuthStatus.addEventListener('click', () => {
      openAuthModal();
    });
  }

  // 認証モーダルの閉じる・キャンセルボタン
  const btnCloseAuth = document.getElementById('btn-close-auth-modal');
  if (btnCloseAuth) {
    btnCloseAuth.addEventListener('click', closeAuthModal);
  }
  const btnCancelAuth = document.getElementById('btn-cancel-auth');
  if (btnCancelAuth) {
    btnCancelAuth.addEventListener('click', closeAuthModal);
  }

  // 認証モーダル背景クリックで閉じる
  const modalAuth = document.getElementById('modal-auth');
  if (modalAuth) {
    modalAuth.addEventListener('click', (e) => {
      if (e.target === modalAuth) {
        closeAuthModal();
      }
    });
  }

  // 認証フォーム送信
  const formAuth = document.getElementById('form-auth');
  if (formAuth) {
    formAuth.addEventListener('submit', (e) => {
      e.preventDefault();
      handleAuthSubmit();
    });
  }

  // パスワード表示切替ボタン (👁️)
  document.querySelectorAll('.btn-toggle-pw').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-target');
      const input = document.getElementById(targetId);
      if (!input) return;
      if (input.type === 'password') {
        input.type = 'text';
        btn.textContent = '🔒';
      } else {
        input.type = 'password';
        btn.textContent = '👁️';
      }
    });
  });

  // 設定タブ: 合言葉保存ボタン
  const btnSavePasscodes = document.getElementById('btn-save-passcodes');
  if (btnSavePasscodes) {
    btnSavePasscodes.addEventListener('click', handleSavePasscodes);
  }

  // 設定タブ: 再認証ボタン
  const btnReAuth = document.getElementById('btn-re-auth');
  if (btnReAuth) {
    btnReAuth.addEventListener('click', () => {
      openAuthModal('再認証を行います。合言葉を入力してください。');
    });
  }

  // ログアウトボタン (モーダル内 & 設定タブ内)
  const btnModalLogout = document.getElementById('btn-modal-logout');
  if (btnModalLogout) {
    btnModalLogout.addEventListener('click', handleLogout);
  }
  const btnSettingsLogout = document.getElementById('btn-settings-logout');
  if (btnSettingsLogout) {
    btnSettingsLogout.addEventListener('click', handleLogout);
  }
}

// 権限UIの更新
function updateAuthUI() {
  const role = api.getAuthRole();
  const isAdmin = api.isAdmin();
  const hasPasscode = !!api.getPasscode();
  const gasConfigured = !!api.getGasUrl();

  // body のロールクラス設定
  document.body.classList.toggle('role-officer', !isAdmin);
  document.body.classList.toggle('role-admin', isAdmin);

  // ヘッダーバッジの更新
  const btnAuthStatus = document.getElementById('btn-auth-status');
  const authIcon = document.getElementById('auth-role-icon');
  const authLabel = document.getElementById('auth-role-label');

  if (btnAuthStatus && authIcon && authLabel) {
    btnAuthStatus.className = 'auth-role-badge';
    const isSheetSynced = !!state.isSheetSynced;

    if (!hasPasscode) {
      btnAuthStatus.classList.add('unauth');
      authIcon.textContent = '🔒';
      authLabel.textContent = '未認証';

      // スプレッドシート同期後に表示・押下可能にする
      if (isSheetSynced) {
        btnAuthStatus.style.display = 'inline-flex';
        btnAuthStatus.disabled = false;
        btnAuthStatus.removeAttribute('disabled');
        btnAuthStatus.title = 'クリックして役員合言葉を入力し、名簿を開く';
        btnAuthStatus.style.cursor = 'pointer';
        btnAuthStatus.style.opacity = '1';
      } else {
        // 同期前（GAS URL未設定、または起動時接続確認前）は非表示・押下不可
        btnAuthStatus.style.display = 'none';
        btnAuthStatus.disabled = true;
        btnAuthStatus.setAttribute('disabled', 'disabled');
      }
    } else {
      // 認証済み（管理者 / 役員）の場合は常に表示・押下可能
      btnAuthStatus.style.display = 'inline-flex';
      btnAuthStatus.disabled = false;
      btnAuthStatus.removeAttribute('disabled');
      btnAuthStatus.style.cursor = 'pointer';
      btnAuthStatus.style.opacity = '1';

      if (isAdmin) {
        btnAuthStatus.classList.add('admin');
        authIcon.textContent = '👑';
        authLabel.textContent = '管理者';
        btnAuthStatus.title = '管理者として認証中（クリックで合言葉変更・ログアウト）';
      } else {
        btnAuthStatus.classList.add('officer');
        authIcon.textContent = '👤';
        authLabel.textContent = '役員';
        btnAuthStatus.title = '役員として認証中（クリックで合言葉変更・ログアウト）';
      }
    }
  }

  // 設定タブ内の権限表示更新
  const settingsBadge = document.getElementById('settings-current-role-badge');
  const settingsDesc = document.getElementById('settings-role-desc');
  const adminPassInput = document.getElementById('setting-admin-passcode');
  const btnSavePass = document.getElementById('btn-save-passcodes');

  if (settingsBadge && settingsDesc) {
    if (isAdmin) {
      settingsBadge.className = 'auth-badge-pill admin';
      settingsBadge.textContent = '👑 管理者権限';
      settingsDesc.textContent = '名簿の新規追加・編集・削除、役職・ブロック設定、合言葉の変更を含む全機能が利用可能です。';
      if (adminPassInput) adminPassInput.disabled = false;
      if (btnSavePass) {
        btnSavePass.disabled = false;
        btnSavePass.style.opacity = '1';
        btnSavePass.style.cursor = 'pointer';
      }
    } else {
      settingsBadge.className = 'auth-badge-pill officer';
      settingsBadge.textContent = '👤 一般役員権限（閲覧・印刷専用）';
      settingsDesc.textContent = '名簿の閲覧、帳票印刷、会費集金チェックが可能です。名簿の編集や各種設定の変更は管理者のみ行えます。';
      if (adminPassInput) adminPassInput.disabled = true;
      if (btnSavePass) {
        btnSavePass.disabled = true;
        btnSavePass.style.opacity = '0.5';
        btnSavePass.style.cursor = 'not-allowed';
      }
    }
  }

  // 新規登録ボタンの見た目・ツールチップ
  const btnAdd = document.getElementById('btn-open-add-member');
  if (btnAdd) {
    if (isAdmin) {
      btnAdd.title = '新規会員の登録';
      btnAdd.style.opacity = '1';
    } else {
      btnAdd.title = '新規会員の登録（管理者権限が必要です）';
      btnAdd.style.opacity = '0.7';
    }
  }

  // システム管理タブの表示制御（管理者のみ表示）
  const navAdmin = document.getElementById('nav-btn-admin');
  const mobileNavAdmin = document.getElementById('mobile-nav-admin');
  if (navAdmin) navAdmin.style.display = isAdmin ? 'inline-flex' : 'none';
  if (mobileNavAdmin) mobileNavAdmin.style.display = isAdmin ? 'flex' : 'none';

  // 非管理者なのにシステム管理タブを開いていた場合は名簿一覧タブへ安全に戻す
  if (!isAdmin && state.currentTab === 'tab-admin') {
    switchTab('tab-members');
  }
}

// 認証モーダルを開く
function openAuthModal(reasonMessage = '') {
  const modal = document.getElementById('modal-auth');
  const input = document.getElementById('auth-input-passcode');
  const errorMsg = document.getElementById('auth-error-msg');
  const btnClose = document.getElementById('btn-close-auth-modal');
  const logoutArea = document.getElementById('auth-logout-area');
  if (!modal) return;

  const hasPasscode = !!api.getPasscode();

  // 右上の×ボタンは常に表示（未認証時でも元の画面に戻れるようにする）
  if (btnClose) {
    btnClose.style.display = 'block';
  }
  // ログアウトボタンは認証中のみ表示
  if (logoutArea) {
    logoutArea.style.display = hasPasscode ? 'block' : 'none';
  }

  if (input) {
    input.value = '';
  }

  if (errorMsg) {
    if (reasonMessage) {
      errorMsg.textContent = reasonMessage;
      errorMsg.style.display = 'block';
    } else {
      errorMsg.style.display = 'none';
    }
  }

  modal.classList.add('active');
  setTimeout(() => {
    if (input) input.focus();
  }, 100);
}

// 認証モーダルを閉じる
function closeAuthModal() {
  const modal = document.getElementById('modal-auth');
  if (modal) modal.classList.remove('active');
}

// ログアウト処理（未認証に戻す）
function handleLogout() {
  const roleName = api.isAdmin() ? '管理者' : '一般役員';
  const ok = confirm(`現在【${roleName}】として認証されています。\n\n認証を解除して「未認証」の状態に戻しますか？\n・画面上の名簿データは非表示になります。\n・再度閲覧するには役員合言葉の入力が必要になります。`);
  if (!ok) return;

  // 認証情報の破棄
  api.clearAuth();

  // メモリ上の会員データ・申請データを消去（共用端末での情報保護）
  state.members = [];
  state.applications = [];

  // UI・バッジ・表示ビューの再描画
  updateAuthUI();
  renderAllViews();
  closeAuthModal();

  playTone('toggle');
  showToast('認証を解除しました（未認証状態に戻りました）', '🔒');
}

// 認証の実行
async function handleAuthSubmit() {
  const input = document.getElementById('auth-input-passcode');
  const errorMsg = document.getElementById('auth-error-msg');
  const btnSubmit = document.getElementById('btn-submit-auth');
  const btnSpinner = document.getElementById('auth-btn-spinner');
  const btnText = document.getElementById('auth-btn-text');

  const code = (input ? input.value : '').trim();
  if (!code) {
    if (errorMsg) {
      errorMsg.textContent = '合言葉を入力してください';
      errorMsg.style.display = 'block';
    }
    return;
  }

  // UIを処理中に
  if (btnSubmit) btnSubmit.disabled = true;
  if (btnSpinner) btnSpinner.style.display = 'inline-block';
  if (btnText) btnText.textContent = '照合中...';
  if (errorMsg) errorMsg.style.display = 'none';

  const result = await api.verifyPasscode(code, (status, text) => {
    updateSyncStatus(status, text);
  });

  // UI復元
  if (btnSubmit) btnSubmit.disabled = false;
  if (btnSpinner) btnSpinner.style.display = 'none';
  if (btnText) btnText.textContent = '認証して名簿を開く';

  if (result.success) {
    closeAuthModal();
    updateAuthUI();
    const roleName = result.role === 'admin' ? '👑 管理者' : '👤 一般役員';
    showToast(`認証成功: ${roleName}としてログインしました`, '🔑');
    playTone('success');
    await loadData();
  } else {
    if (errorMsg) {
      errorMsg.textContent = result.error || '合言葉が正しくありません';
      errorMsg.style.display = 'block';
    }
    if (input) {
      input.focus();
      input.select();
    }
    playTone('delete');
  }
}

// 設定タブからの合言葉保存
async function handleSavePasscodes() {
  if (!api.isAdmin()) {
    alert('合言葉の変更には管理者権限が必要です。');
    return;
  }

  const officerPass = (document.getElementById('setting-officer-passcode')?.value || '').trim();
  const adminPass = (document.getElementById('setting-admin-passcode')?.value || '').trim();

  if (!officerPass) {
    alert('一般役員用合言葉を入力してください。空欄にはできません。');
    return;
  }

  const btn = document.getElementById('btn-save-passcodes');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '保存中...';
  }

  const res = await api.saveSettings({
    passcode: officerPass,
    adminPasscode: adminPass
  }, (status, text) => {
    updateSyncStatus(status, text);
  });

  if (btn) {
    btn.disabled = false;
    btn.textContent = '💾 合言葉設定をスプレッドシートに保存';
  }

  if (res && res.success) {
    // 自身のセッションパスコードも更新（管理者パスコードが入力されていればそれをセット）
    api.setPasscode(adminPass || officerPass);
    showToast('合言葉設定をスプレッドシートに保存しました！', '🔐');
    playTone('success');
    updateAuthUI();
  } else {
    alert(`合言葉の保存に失敗しました: ${res?.error || '通信エラー'}`);
  }
}

// =============================================================================
// コンビニ収納用CSV設定 & 出力機能（全46項目・ヘッダーなし・Shift-JIS）
// =============================================================================

// 支払期限文字列を input[type="date"] 用の YYYY-MM-DD に変換
function normalizeConvenienceDueDateForInput(val) {
  const s = String(val || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const digits = s.replace(/\D/g, '');
  if (digits.length === 8) {
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  }
  return normalizeDateToYmd(s);
}

// 支払期限文字列をCSV出力用の YYYYMMDD に変換
function formatConvenienceDueDateForCsv(val) {
  const s = String(val || '').trim();
  if (!s) return '';
  const digits = s.replace(/\D/g, '');
  if (digits.length === 8) return digits;
  const ymd = normalizeDateToYmd(s);
  return ymd ? ymd.replace(/-/g, '') : '';
}

// システム管理タブ: コンビニ収納CSV設定欄を描画
function renderConvenienceSettings() {
  const cfg = state.convenienceConfig || (typeof api !== 'undefined' && typeof api.getLocalConvenienceConfig === 'function' ? api.getLocalConvenienceConfig() : {}) || {};

  const elAmount = document.getElementById('conv-cfg-amount');
  const elDueDate = document.getElementById('conv-cfg-due-date');
  const elBillingType = document.getElementById('conv-cfg-billing-type');
  const elPayeasy = document.getElementById('conv-cfg-payeasy-option');
  const elReceipt = document.getElementById('conv-cfg-receipt-note');

  if (elAmount) elAmount.value = cfg.amount !== undefined && cfg.amount !== null ? String(cfg.amount) : '';
  if (elDueDate) elDueDate.value = normalizeConvenienceDueDateForInput(cfg.dueDate);
  if (elBillingType) elBillingType.value = cfg.billingType || '';
  if (elPayeasy) elPayeasy.value = cfg.payeasyOption || '';
  if (elReceipt) elReceipt.value = cfg.receiptNote || '';
}

// システム管理タブ: コンビニ収納CSV設定を保存
async function handleSaveConvenienceConfig() {
  if (!api.isAdmin()) {
    alert('コンビニ収納CSV設定の変更には管理者権限が必要です。');
    return;
  }

  const amount = (document.getElementById('conv-cfg-amount')?.value || '').trim();
  const dueDateInput = (document.getElementById('conv-cfg-due-date')?.value || '').trim();
  const billingType = (document.getElementById('conv-cfg-billing-type')?.value || '').trim();
  const payeasyOption = (document.getElementById('conv-cfg-payeasy-option')?.value || '').trim();
  const receiptNote = (document.getElementById('conv-cfg-receipt-note')?.value || '').trim();

  if (amount !== '' && (!/^\d+$/.test(amount) || Number(amount) < 0)) {
    alert('請求金額は0以上の半角数字で入力してください。');
    return;
  }

  const newConfig = {
    amount: amount,
    dueDate: dueDateInput,
    billingType: billingType,
    payeasyOption: payeasyOption,
    receiptNote: receiptNote
  };

  const btn = document.getElementById('btn-save-convenience-config');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '保存中...';
  }

  const res = await api.saveSettings({ convenienceConfig: newConfig }, (status, text) => {
    updateSyncStatus(status, text);
  });

  state.convenienceConfig = newConfig;

  if (btn) {
    btn.disabled = false;
    btn.textContent = '💾 コンビニ収納設定を保存';
  }

  playTone('success');
  if (res && res.localOnly) {
    showToast('コンビニ収納CSV設定を保存しました！', '💾');
  } else if (res && res.success) {
    showToast('コンビニ収納CSV設定を保存し、スプレッドシートと同期しました！', '☁️');
  } else {
    showToast('ローカルに保存しました（スプレッドシート同期はオフライン）', '💾');
  }
}

// 会費タブ: コンビニ収納CSV出力モーダルを開く
function openConvenienceCsvModal() {
  const modal = document.getElementById('modal-convenience-csv');
  if (!modal) return;

  const cfg = state.convenienceConfig || api.getLocalConvenienceConfig() || {};
  const activeMembers = (state.members || []).filter(m => isMemberActive(m));
  const unpaidMembers = activeMembers.filter(m => m.fee_status !== '納入済' && m.fee_status !== '免除');

  const elCountAll = document.getElementById('conv-count-all-active');
  const elCountUnpaid = document.getElementById('conv-count-unpaid-only');
  if (elCountAll) elCountAll.textContent = `対象: ${activeMembers.length}世帯`;
  if (elCountUnpaid) elCountUnpaid.textContent = `対象: ${unpaidMembers.length}世帯（免除除く）`;

  const elAmount = document.getElementById('conv-export-amount');
  const elDueDate = document.getElementById('conv-export-due-date');
  if (elAmount) elAmount.value = cfg.amount !== undefined && cfg.amount !== null ? String(cfg.amount) : '';
  if (elDueDate) elDueDate.value = normalizeConvenienceDueDateForInput(cfg.dueDate);
  updateConvenienceDueDatePreview();

  const summaryBox = document.getElementById('conv-export-config-summary');
  const missingFixed = [];
  if (!String(cfg.billingType || '').trim()) missingFixed.push('請求種別');
  if (!String(cfg.payeasyOption || '').trim()) missingFixed.push('ペイジーオプション');

  if (summaryBox) {
    summaryBox.classList.toggle('has-warning', missingFixed.length > 0);
    const warningHtml = missingFixed.length > 0
      ? `<div style="color: #b45309; font-weight: 700; margin-bottom: 6px;">⚠️ 必須の固定項目（${escapeHtml(missingFixed.join('・'))}）が未設定です。システム管理タブで設定してください。</div>`
      : '';
    summaryBox.innerHTML = `
      ${warningHtml}
      <div style="font-weight: 700; margin-bottom: 4px; color: var(--text-color);">現在の固定設定（システム管理）</div>
      <div>・請求種別（17列目）: <strong>${escapeHtml(cfg.billingType || '未設定')}</strong></div>
      <div>・ペイジーオプション（19列目）: <strong>${escapeHtml(cfg.payeasyOption || '未設定')}</strong></div>
      <div>・領収書但し書き（30列目）: <strong>${escapeHtml(cfg.receiptNote || '（空欄）')}</strong></div>
    `;
  }

  const btnGotoSettings = document.getElementById('btn-goto-convenience-settings');
  if (btnGotoSettings) {
    btnGotoSettings.style.display = api.isAdmin() ? 'inline-flex' : 'none';
  }

  modal.classList.add('active');
}

function closeConvenienceCsvModal() {
  const modal = document.getElementById('modal-convenience-csv');
  if (modal) modal.classList.remove('active');
}

function updateConvenienceDueDatePreview() {
  const elDueDate = document.getElementById('conv-export-due-date');
  const elPreview = document.getElementById('conv-export-due-date-preview');
  if (!elDueDate || !elPreview) return;
  const ymd = formatConvenienceDueDateForCsv(elDueDate.value);
  elPreview.textContent = ymd ? `出力形式: ${ymd}` : '出力形式: 未指定';
}

// Shift-JIS エンコード用逆引きテーブル（初回のみ構築・オフライン対応）
let _sjisEncodeTableCache = null;
function getShiftJisEncodeTable() {
  if (_sjisEncodeTableCache) return _sjisEncodeTableCache;
  const table = new Map();
  const decoder = new TextDecoder('shift-jis');

  // ASCII (0x00 - 0x7F)
  for (let b = 0x00; b <= 0x7f; b++) {
    table.set(String.fromCharCode(b), [b]);
  }
  // 半角カナ (0xA1 - 0xDF)
  for (let b = 0xa1; b <= 0xdf; b++) {
    const ch = decoder.decode(new Uint8Array([b]));
    if (ch && ch !== '\uFFFD' && !table.has(ch)) {
      table.set(ch, [b]);
    }
  }
  // 2バイト文字 (CP932 / Shift-JIS)
  const leadRanges = [[0x81, 0x9f], [0xe0, 0xfc]];
  const pair = new Uint8Array(2);
  for (const [start, end] of leadRanges) {
    for (let b1 = start; b1 <= end; b1++) {
      pair[0] = b1;
      for (let b2 = 0x40; b2 <= 0xfc; b2++) {
        if (b2 === 0x7f) continue;
        pair[1] = b2;
        const ch = decoder.decode(pair);
        if (ch && ch.length === 1 && ch !== '\uFFFD' && !table.has(ch)) {
          table.set(ch, [b1, b2]);
        }
      }
    }
  }

  // JIS揺らぎ文字（波ダッシュ・全角マイナス等）のフォールバック補完
  if (!table.has('\u301C') && table.has('\uFF5E')) table.set('\u301C', table.get('\uFF5E')); // 〜 -> ～
  if (!table.has('\u2212') && table.has('\uFF0D')) table.set('\u2212', table.get('\uFF0D')); // − -> －
  if (!table.has('\u2014') && table.has('\u2015')) table.set('\u2014', table.get('\u2015')); // — -> ―

  _sjisEncodeTableCache = table;
  return table;
}

// 文字列を Shift-JIS の Uint8Array に変換
function encodeStringToShiftJis(str) {
  const table = getShiftJisEncodeTable();
  const bytes = [];
  for (const ch of String(str || '')) {
    const mapped = table.get(ch);
    if (mapped) {
      for (let i = 0; i < mapped.length; i++) {
        bytes.push(mapped[i]);
      }
    } else {
      bytes.push(0x3f); // 変換不可文字は '?'
    }
  }
  return new Uint8Array(bytes);
}

// コンビニ収納CSVセルのエスケープ（必要時のみダブルクォート囲み）
function escapeConvenienceCsvCell(val) {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

// コンビニ収納用CSV生成・ダウンロード
function exportConvenienceCsv() {
  const targetRadio = document.querySelector('input[name="conv-export-target"]:checked');
  const targetMode = targetRadio ? targetRadio.value : 'all_active';

  const amountStr = (document.getElementById('conv-export-amount')?.value || '').trim();
  const dueDateRaw = (document.getElementById('conv-export-due-date')?.value || '').trim();
  const dueDateYmd = formatConvenienceDueDateForCsv(dueDateRaw);

  const cfg = state.convenienceConfig || api.getLocalConvenienceConfig() || {};
  const billingType = String(cfg.billingType || '').trim();
  const payeasyOption = String(cfg.payeasyOption || '').trim();
  const receiptNote = String(cfg.receiptNote || '').trim();

  // 必須チェック
  if (!amountStr || !/^\d+$/.test(amountStr)) {
    alert('請求金額を半角数字で入力してください。');
    document.getElementById('conv-export-amount')?.focus();
    return;
  }
  if (!dueDateYmd) {
    alert('支払期限を選択してください。');
    document.getElementById('conv-export-due-date')?.focus();
    return;
  }
  if (!billingType || !payeasyOption) {
    const missing = [];
    if (!billingType) missing.push('請求種別');
    if (!payeasyOption) missing.push('ペイジーオプション');
    alert(`必須の固定項目（${missing.join('・')}）が未設定です。\n「システム管理」タブの「コンビニ収納CSV出力設定」で登録してから出力してください。`);
    return;
  }

  // 対象会員抽出
  let targetMembers = (state.members || []).filter(m => isMemberActive(m));
  if (targetMode === 'unpaid_only') {
    targetMembers = targetMembers.filter(m => m.fee_status !== '納入済' && m.fee_status !== '免除');
  }

  if (targetMembers.length === 0) {
    alert('出力対象の会員が0件です。');
    return;
  }

  // 班順（自然順）→ 会員ID順でソート
  const sortedMembers = [...targetMembers].sort((a, b) => {
    const banCmp = String(a.ban || '').localeCompare(String(b.ban || ''), 'ja', { numeric: true });
    if (banCmp !== 0) return banCmp;
    return String(a.id || '').localeCompare(String(b.id || ''), 'ja', { numeric: true });
  });

  // 全46項目（ヘッダー行なし）を構築
  // 将来的に顧客番号の連番採番や出力履歴保持へ拡張しやすいよう行ビルダーを分離
  const lines = sortedMembers.map(m => {
    const row = new Array(46).fill('');
    const customerNo = String(m.id || '').trim();
    const customerName = String(m.name || '').trim();
    const banName = String(m.ban || '').trim();

    row[0]  = customerNo;    // 1列目: 顧客番号（名簿の会員ID）
    row[1]  = customerName;  // 2列目: 顧客名（全角）
    row[7]  = amountStr;     // 8列目: 請求金額
    row[8]  = dueDateYmd;    // 9列目: 支払期限（YYYYMMDD）
    row[12] = banName;       // 13列目: 送付先名称2（50文字）= 班名
    row[14] = customerName;  // 15列目: 送付先名称3（50文字）= 会員氏名
    row[16] = billingType;   // 17列目: 請求種別（固定値）
    row[18] = payeasyOption; // 19列目: ペイジーオプション（固定値）
    row[29] = receiptNote;   // 30列目: 領収書但し書き（固定値）
    // 38列目(row[37]), 42列目(row[41]) は空欄
    row[45] = amountStr;     // 46列目: 金額（請求金額と同値）

    return row.map(escapeConvenienceCsvCell).join(',');
  });

  const csvText = lines.join('\r\n') + '\r\n';
  const sjisBytes = encodeStringToShiftJis(csvText);
  const blob = new Blob([sjisBytes], { type: 'text/csv;charset=shift_jis;' });

  const todayStr = formatCurrentDate().replace(/-/g, '');
  const targetLabel = targetMode === 'unpaid_only' ? '未納のみ' : '全現役会員';
  const fileName = `コンビニ収納_${targetLabel}_${todayStr}.csv`;

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  closeConvenienceCsvModal();
  playTone('success');
  showToast(`コンビニ収納用CSV（${targetLabel}: ${sortedMembers.length}件 / Shift-JIS）を出力しました`, '🏪');
}

