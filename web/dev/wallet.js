// Dev only: paste into the console on the local page (or inject with a browser tool) to get a test wallet that the
// page finds through EIP-6963. Requests go to dev.mjs's /dev/wallet. Never served by the deployed site.
(() => {
  const listeners = {};
  const provider = {
    isDevWallet: true,
    async request({ method, params }) {
      const r = await fetch('/dev/wallet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method, params }) }).then((x) => x.json());
      if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
      return r.result;
    },
    on(e, f) { (listeners[e] ||= []).push(f); return provider; },
    removeListener(e, f) { listeners[e] = (listeners[e] || []).filter((g) => g !== f); return provider; },
  };
  const info = { uuid: '00000000-0000-4000-8000-00000000dev1', name: 'Dev wallet (Sepolia)', icon: 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22/%3E', rdns: 'local.devwallet' };
  const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }));
  window.addEventListener('eip6963:requestProvider', announce);
  window.ethereum = provider;
  announce();
  return 'dev wallet ready';
})();
