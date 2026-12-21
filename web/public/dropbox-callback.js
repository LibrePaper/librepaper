(() => {
  const params = new URLSearchParams(location.search);
  const state = params.get('state');
  const code = params.get('code');
  const error = params.get('error_description') || params.get('error');
  if (state) {
    const channel = new BroadcastChannel(`librepaper-dropbox:${state}`);
    channel.postMessage({ type: 'librepaper-dropbox-oauth', state, code, error });
    channel.close();
  }
  history.replaceState(null, '', location.pathname);
  window.close();
})();
