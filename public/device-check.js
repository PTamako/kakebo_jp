'use strict';

(() => {
  const runButton = document.getElementById('run-check');
  const downloadButton = document.getElementById('download-report');
  const notice = document.getElementById('notice');
  const results = document.getElementById('automatic-results');
  const manualBoxes = [...document.querySelectorAll('[data-check]')];
  let report = null;

  const result = (id, title, state, detail) => ({ id, title, state, detail });

  async function probeStorage() {
    if (!window.indexedDB) return result('storage', '下書きの端末保存', 'attention', 'このブラウザーでは端末保存を利用できません。');
    // Use a unique database owned solely by this invocation; never touch app DBs.
    const name = 'kakeibo-device-check-' + crypto.randomUUID();
    let db;
    try {
      await new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        let finished = false;
        const timer = setTimeout(() => { finished = true; reject(new Error('timeout')); }, 5000);
        const fail = () => { if (finished) return; finished = true; clearTimeout(timer); reject(new Error('storage')); };
        request.onupgradeneeded = () => request.result.createObjectStore('probe');
        request.onerror = fail;
        request.onblocked = fail;
        request.onsuccess = () => {
          if (finished) { request.result.close(); indexedDB.deleteDatabase(name); return; }
          db = request.result;
          const tx = db.transaction('probe', 'readwrite');
          tx.objectStore('probe').put('read-write-ok', 'check');
          const read = tx.objectStore('probe').get('check');
          let value;
          read.onsuccess = () => { value = read.result; };
          tx.onerror = fail;
          tx.onabort = fail;
          tx.oncomplete = () => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            value === 'read-write-ok' ? resolve() : reject(new Error('readback'));
          };
        };
      });
      return result('storage', '下書きの端末保存', 'pass', '専用の一時データを保存して読み戻せました。実際の下書きは下の手順で確認してください。');
    } catch {
      return result('storage', '下書きの端末保存', 'attention', '保存を確認できません。端末の空き容量やブラウザーの設定を確認してください。');
    } finally {
      db?.close();
      indexedDB.deleteDatabase(name);
    }
  }

  async function probeSession() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch('/api/homeflow-sso/me', {
        credentials: 'same-origin', cache: 'no-store', signal: controller.signal
      });
      if (response.status === 200) {
        // Validate the same response contract as the app; never retain identity
        // fields in the diagnostic report or treat an HTML fallback as login.
        const body = await response.json().catch(() => null);
        if (body?.ok === true && body?.ledger_access === false && typeof body?.identity?.user_id === 'string' && body.identity.user_id) {
          return result('session', 'HomeFlow との接続', 'pass', 'この画面のログイン接続を確認できました。表示される本人情報も家計簿で確認してください。');
        }
        return result('session', 'HomeFlow との接続', 'attention', 'ログイン状態の応答を確認できませんでした。家計簿を開いて確認してください。');
      }
      if (response.status === 401) return result('session', 'HomeFlow との接続', 'attention', '接続できました。家計簿で HomeFlow にログインしてから再確認してください。');
      return result('session', 'HomeFlow との接続', 'attention', '接続先が一時的に利用できません。家計簿の画面で状態を確認してください。');
    } catch {
      return result('session', 'HomeFlow との接続', 'attention', '現在は接続を確認できません。ネット接続を戻して再確認してください。');
    } finally { clearTimeout(timer); }
  }

  async function probeOfflineShell() {
    if (!('serviceWorker' in navigator)) return result('offline', 'オフライン起動の準備', 'attention', 'このブラウザーではオフライン起動に必要な機能を利用できません。');
    try {
      // Workbox stores HTML under /index.html?__WB_REVISION__=<digest>.
      const shell = 'caches' in window ? await caches.match('/index.html', { ignoreSearch: true }) : null;
      const cachedHtml = shell?.ok && /^text\/html\b/i.test(shell.headers.get('content-type') || '');
      if (navigator.serviceWorker.controller && cachedHtml) return result('offline', 'オフライン起動の準備', 'pass', '起動画面の保存を確認できました。機内モードでの実際の再起動は下の手順で確認してください。');
      return result('offline', 'オフライン起動の準備', 'attention', '先に家計簿をオンラインで開き、読み込み完了後にこの画面へ戻ってください。');
    } catch {
      return result('offline', 'オフライン起動の準備', 'attention', '起動画面の保存状態を確認できませんでした。家計簿をオンラインで開き直してください。');
    }
  }

  function render(items) {
    results.replaceChildren();
    for (const item of items) {
      const row = document.createElement('div');
      const title = document.createElement('dt');
      const label = document.createElement('span');
      label.textContent = item.title;
      const state = document.createElement('span');
      state.className = 'state ' + item.state;
      state.textContent = item.state === 'pass' ? '確認済み' : '要確認';
      const detail = document.createElement('dd');
      detail.textContent = item.detail;
      title.append(label, state);
      row.append(title, detail);
      results.append(row);
    }
  }

  runButton.addEventListener('click', async () => {
    runButton.disabled = true;
    downloadButton.disabled = true;
    notice.textContent = '端末の機能と接続を確認しています…';
    try {
      const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
      const checks = [
        result('secure-context', '安全な接続', window.isSecureContext ? 'pass' : 'attention', window.isSecureContext ? '安全な接続で開いています。' : 'HTTPS の家計簿から開き直してください。'),
        result('installed-mode', 'ホーム画面からの起動', standalone ? 'pass' : 'attention', standalone ? 'ホーム画面版として開いています。' : 'ブラウザーのタブで開いています。ホーム画面に追加した家計簿の管理画面から開いてください。'),
        ...await Promise.all([probeStorage(), probeOfflineShell(), probeSession()])
      ];
      report = { format: 'kakeibo-device-readiness', version: 1, checkedAt: new Date().toISOString(), automaticChecks: checks };
      render(checks);
      notice.textContent = '自動確認が完了しました。実機操作の項目も確認してください。';
      downloadButton.disabled = false;
    } catch {
      report = null;
      notice.textContent = '確認を完了できませんでした。家計簿を開き直して、もう一度お試しください。';
    } finally { runButton.disabled = false; }
  });

  for (const box of manualBoxes) box.addEventListener('change', () => {
    document.getElementById('manual-status').textContent = '実機操作：' + manualBoxes.filter(item => item.checked).length + ' / ' + manualBoxes.length + ' 項目を確認済み';
  });

  downloadButton.addEventListener('click', () => {
    if (!report) return;
    const data = { ...report, manualChecks: manualBoxes.map(box => ({ id: box.dataset.check, state: box.checked ? 'user_confirmed' : 'pending' })) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'kakeibo-device-check-' + new Date().toISOString().slice(0, 10) + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
})();
