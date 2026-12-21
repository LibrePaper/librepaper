(() => {
  const params = new URLSearchParams(location.search);
  const state = params.get('state');
  const code = params.get('code');
  const error = params.get('error_description') || params.get('error');
  if (window.opener) {
    window.opener.postMessage({ type: 'librepaper-dropbox-oauth', state, code, error }, location.origin);
  }
  history.replaceState(null, '', location.pathname);
  window.close();
})();
