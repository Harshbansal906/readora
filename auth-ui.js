(function () {
  'use strict';

  const API_BASE = window.location.protocol === 'file:' ? 'http://localhost:5000' : '';

  function initAuthTheme() {
    const saved = localStorage.getItem('readora_theme') || 'light';
    document.documentElement.setAttribute('data-theme', saved);
  }

  function showAuthAlert(message, type) {
    const box = document.getElementById('auth-alert');
    const text = document.getElementById('auth-alert-text');
    if (!box || !text) return;
    text.textContent = message;
    box.className = 'auth-alert visible ' + (type === 'success' ? 'success' : 'error');
  }

  function hideAuthAlert() {
    const box = document.getElementById('auth-alert');
    if (box) box.className = 'auth-alert';
  }

  async function redirectIfAuthenticated() {
    try {
      const token = localStorage.getItem('readora_token');
      const headers = token ? { Authorization: 'Bearer ' + token } : {};
      const res = await fetch(API_BASE + '/api/auth/me', {
        headers: headers,
        credentials: 'include'
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.success && data.user) {
          window.location.href = data.user.onboarding_completed === false ? '/onboarding' : '/';
        }
      }
    } catch (e) {}
  }

  function bindGoogleAuthButton(mode) {
    const btn = document.getElementById('btn-google-continue');
    const label = document.getElementById('btn-google-label');
    if (!btn) return;

    btn.addEventListener('click', async function () {
      hideAuthAlert();
      btn.disabled = true;
      if (label) label.textContent = 'Connecting to Google...';

      try {
        const res = await fetch(API_BASE + '/api/auth/google/config', { credentials: 'include' });
        const cfg = await res.json();

        if (!res.ok || !cfg || !cfg.redirectFlowConfigured) {
          btn.disabled = false;
          if (label) label.textContent = 'Continue with Google';
          showAuthAlert(
            'Google sign-in is not configured on the server yet. Please configure GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.',
            'error'
          );
          return;
        }

        window.location.href = API_BASE + '/api/auth/google?mode=' + encodeURIComponent(mode || 'signin');
      } catch (err) {
        btn.disabled = false;
        if (label) label.textContent = 'Continue with Google';
        showAuthAlert('Unable to reach the READORA authentication server. Please try again.', 'error');
      }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    initAuthTheme();

    const params = new URLSearchParams(window.location.search);
    const errMsg = params.get('error');
    if (errMsg) {
      showAuthAlert(errMsg, 'error');
    }

    const mode = document.body.getAttribute('data-auth-mode') || 'signin';
    bindGoogleAuthButton(mode);

    if (!errMsg) {
      redirectIfAuthenticated();
    }
  });
})();
