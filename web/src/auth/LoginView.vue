<script setup lang="ts">
/**
 * Local auth with no session: sign in, claim a fresh install, accept an
 * invite, or ask for an account. A request makes a pending account; signing
 * in to it lands in the waiting room, which opens the app once approved.
 */
import { computed, nextTick, onMounted, ref } from 'vue';
import { api } from '../core/api.ts';
import { t } from '../i18n/i18n.ts';
import AuthScene from './AuthScene.vue';
import { useSession } from '../stores/session.ts';

type Mode = 'setup' | 'join' | 'signin' | 'request';
const TEXT: Record<Mode, { title: string, help: string, submit: string }> = {
  setup: { title: t('Create the administrator'), help: t('The first account owns this installation and can invite others.'), submit: t('Create administrator') },
  join: { title: t('Accept invitation'), help: t('Create your account using this invitation.'), submit: t('Create account') },
  signin: { title: t('Sign in'), help: '', submit: t('Sign in') },
  request: { title: t('Request access'), help: t('An administrator approves each request before you can start.'), submit: t('Send request') }
};

const me = useSession().me;
const invite = new URLSearchParams(location.search).get('invite');
if (invite) history.replaceState(null, '', location.pathname);

const mode = ref<Mode>(me.needsSetup && !invite ? 'setup' : invite ? 'join' : 'signin');
const email = ref('');
const password = ref('');
const confirm = ref('');
const note = ref('');
const remember = ref(false);
const msg = ref('');
const busy = ref(false);
const failed = ref(false);
const switched = ref(false);
const emailEl = ref<HTMLInputElement>();
const passwordEl = ref<HTMLInputElement>();
const confirmEl = ref<HTMLInputElement>();

const creating = computed(() => mode.value !== 'signin');
// Only between signing in and asking: setup and invitations have one way through.
const other = computed<Mode | null>(() => (mode.value === 'signin' && me.canRequest ? 'request' : mode.value === 'request' ? 'signin' : null));

function show(next: Mode, text = '') {
  mode.value = next;
  switched.value = !switched.value;
  failed.value = false;
  msg.value = text;
  nextTick(() => emailEl.value?.focus());
}
function switchMode() {
  if (!other.value) return;
  show(other.value);
  password.value = confirm.value = '';
}

const signIn = (keep = false) => api.post('/api/auth/login', { email: email.value, password: password.value, remember: keep });

async function submit() {
  msg.value = '';
  failed.value = false;
  if (creating.value && password.value !== confirm.value) {
    msg.value = t('The two passwords do not match.');
    failed.value = true;
    confirmEl.value?.select();
    return;
  }
  const account = { email: email.value, password: password.value, remember: remember.value };
  busy.value = true;
  try {
    if (mode.value === 'setup') await api.post('/api/auth/setup', account);
    else if (mode.value === 'join') await api.post('/api/auth/accept-invite', { ...account, token: invite });
    else if (mode.value === 'signin') await signIn(remember.value);
    else {
      await api.post('/api/auth/request-access', { ...account, note: note.value.trim() || null });
      // Straight into the waiting room. The server says "sent" even for an
      // address that already has an account; then this sign-in fails, and the
      // page says no more than that the request went out.
      try { await signIn(); } catch {
        show('signin', t('Request sent. Once an administrator approves it, sign in with that email and password.'));
        return;
      }
    }
    if (mode.value === 'join') location.href = location.pathname;
    else location.reload();
  } catch (err) {
    msg.value = err.message;
    failed.value = true;
    if (mode.value === 'signin') passwordEl.value?.select();
  } finally {
    busy.value = false;
  }
}

onMounted(() => emailEl.value?.focus());
</script>

<template>
  <AuthScene :busy="busy" :error="failed" @input="failed = false">
    <form class="login-card" :class="{ 'login-switched': switched }" @submit.prevent="submit">
      <h2>{{ TEXT[mode].title }}</h2>
      <div v-if="TEXT[mode].help" class="usage">{{ TEXT[mode].help }}</div>
      <label for="loginEmail">{{ t('Email') }}</label>
      <span class="login-field"><input id="loginEmail" ref="emailEl" v-model="email" type="email" autocomplete="email" required></span>
      <label for="loginPassword">{{ t('Password') }}</label>
      <span class="login-field"><input id="loginPassword" ref="passwordEl" v-model="password" type="password" required
             :autocomplete="creating ? 'new-password' : 'current-password'"
             :minlength="creating && me.passwordMin ? me.passwordMin : undefined"></span>
      <!-- A new password is typed twice, and the rule is said before the server has to. -->
      <template v-if="creating">
        <small v-if="me.passwordMin" class="login-rule">{{ t('At least {min} characters.', { min: me.passwordMin }) }}</small>
        <label for="loginConfirm">{{ t('Confirm password') }}</label>
        <span class="login-field"><input id="loginConfirm" ref="confirmEl" v-model="confirm" type="password" autocomplete="new-password" required></span>
      </template>
      <template v-if="mode === 'request'">
        <label for="loginNote">{{ t('Note to the administrator') }} <span class="login-optional">{{ t('(optional)') }}</span></label>
        <span class="login-field"><textarea id="loginNote" v-model="note" rows="3" maxlength="500" :placeholder="t('Who you are, or why you need access')" /></span>
      </template>
      <label v-if="mode !== 'request'" class="login-remember"><input v-model="remember" type="checkbox"> {{ t('Remember me') }}</label>
      <button class="primary" type="submit" :disabled="busy">{{ TEXT[mode].submit }}</button>
      <div v-if="msg" class="usage login-msg" role="alert">{{ msg }}</div>
      <p v-if="other" class="login-switch">
        {{ other === 'request' ? t("Don't have an account?") : t('Already have one?') }}
        <button type="button" class="link" @click="switchMode">{{ other === 'request' ? t('Request access') : t('Sign in') }}</button>
      </p>
    </form>
  </AuthScene>
</template>
