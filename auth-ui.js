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

  async function loadSuspendedAppealPanel(appealToken) {
    const panel = document.getElementById('appeal-panel');
    const summaryEl = document.getElementById('appeal-status-summary');
    const listEl = document.getElementById('appeal-existing-list');
    const formEl = document.getElementById('appeal-login-form');
    if (!panel || !appealToken) return;

    panel.style.display = 'block';
    try {
      const res = await fetch(API_BASE + '/api/moderation/appeals', {
        headers: { Authorization: 'Bearer ' + appealToken },
        credentials: 'include'
      });
      const data = await res.json();
      if (!res.ok || !data.success || !data.account) {
        if (summaryEl) summaryEl.textContent = 'Appeal session expired. Sign in again to view your moderation status.';
        return;
      }

      const acc = data.account;
      const untilTxt = acc.suspended_until
        ? ' Until: ' + new Date(acc.suspended_until).toLocaleString()
        : (acc.moderation_status === 'permanently_banned' ? ' (Permanent Ban)' : '');
      if (summaryEl) {
        summaryEl.textContent =
          'Account Status: ' + acc.moderation_status + untilTxt +
          (acc.suspension_reason ? ' — Reason: ' + acc.suspension_reason : '');
      }

      const appeals = Array.isArray(data.appeals) ? data.appeals : [];
      if (listEl && appeals.length > 0) {
        listEl.innerHTML = appeals.slice(0, 3).map(function (a) {
          return '<div style="padding:0.45rem 0; border-top:1px solid rgba(0,0,0,0.08);">' +
            '<strong>Status:</strong> ' + String(a.status || 'pending').replace(/[<>&]/g, '') +
            (a.admin_response ? ' — ' + String(a.admin_response).replace(/[<>&]/g, '') : '') +
            '</div>';
        }).join('');
      }

      const hasPending = appeals.some(function (a) { return a.status === 'pending'; });
      if (hasPending && formEl) {
        formEl.style.display = 'none';
      }

      if (formEl && !hasPending) {
        formEl.addEventListener('submit', async function (e) {
          e.preventDefault();
          const textarea = document.getElementById('appeal-reason-input');
          const submitBtn = document.getElementById('btn-submit-login-appeal');
          const reason = textarea ? textarea.value.trim() : '';
          if (reason.length < 10) {
            showAuthAlert('Please enter at least 10 characters explaining your appeal.', 'error');
            return;
          }
          if (submitBtn) submitBtn.disabled = true;
          try {
            const postRes = await fetch(API_BASE + '/api/moderation/appeals', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + appealToken
              },
              credentials: 'include',
              body: JSON.stringify({ reason: reason })
            });
            const postData = await postRes.json();
            if (postRes.ok && postData.success) {
              showAuthAlert(postData.message || 'Appeal submitted for review.', 'success');
              loadSuspendedAppealPanel(appealToken);
            } else {
              showAuthAlert(postData.message || 'Unable to submit appeal.', 'error');
              if (submitBtn) submitBtn.disabled = false;
            }
          } catch (err) {
            showAuthAlert('Network error while submitting appeal.', 'error');
            if (submitBtn) submitBtn.disabled = false;
          }
        });
      }
    } catch (e) {
      if (summaryEl) summaryEl.textContent = 'Unable to load appeal status right now.';
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    initAuthTheme();

    const params = new URLSearchParams(window.location.search);
    const errMsg = params.get('error');
    const suspended = params.get('suspended');
    const appealToken = params.get('appealToken');
    if (errMsg) {
      showAuthAlert(errMsg, 'error');
    }
    if (suspended && appealToken) {
      loadSuspendedAppealPanel(appealToken);
    }

    const mode = document.body.getAttribute('data-auth-mode') || 'signin';
    bindGoogleAuthButton(mode);

    if (!errMsg && !suspended) {
      redirectIfAuthenticated();
    }
  });
})();
