import { create } from 'zustand'
import type {
  AccountResult,
  AccountStatus,
  DevicesResult,
  ExportResult,
  CompleteSignInResult,
  FirstSyncChoice,
  SignInInput,
  SignInProviders,
  SignInResult,
  SignUpInput,
  SignUpResult
} from '@ekagram/contract'
import { platform } from '../platform'
import { i18n } from '../i18n'
import { useToastStore } from './toastStore'

interface AccountStore {
  status: AccountStatus
  loaded: boolean
  /** Loads the current status and follows changes; returns the unsubscribe function. The app connects
   *  once at startup (App.tsx), so status-driven notices reach the user on every screen; further
   *  calls share that one subscription. */
  connect: () => () => void
  signIn: (input: SignInInput) => Promise<SignInResult>
  providers: () => Promise<SignInProviders>
  signInWithGoogle: () => Promise<SignInResult>
  cancelGoogleSignIn: () => Promise<void>
  completeSignIn: (choice: FirstSyncChoice) => Promise<CompleteSignInResult>
  cancelSignIn: () => Promise<void>
  signUp: (input: SignUpInput) => Promise<SignUpResult>
  signOut: () => Promise<void>
  syncNow: () => Promise<void>
  exportData: () => Promise<ExportResult>
  listDevices: () => Promise<DevicesResult>
  revokeDevice: (id: string) => Promise<AccountResult>
  requestDeletion: () => Promise<AccountResult>
  cancelDeletion: () => Promise<AccountResult>
  refresh: () => Promise<void>
}

const SIGNED_OUT: AccountStatus = { user: null, sync: null, choice: null, plan: null }

/** The platform subscription, shared by every connect() caller until the last disconnects. */
let subscription: { unsubscribe: () => void; users: number } | null = null

/** The account and sync status, owned by the platform (the desktop main process). */
export const useAccountStore = create<AccountStore>((set, get) => ({
  status: SIGNED_OUT,
  loaded: false,

  connect: () => {
    const follow = (status: AccountStatus) => {
      // A new record just stayed on this computer because of a plan limit: say so once, wherever the
      // user is (the details are in Settings → Account).
      const before = get().status.plan?.newlyHeld ?? 0
      const now = status.plan?.newlyHeld ?? 0
      if (get().loaded && now > before) {
        useToastStore.getState().pushError(i18n.t('account.plan.heldToast', { count: now - before }))
      }
      set({ status, loaded: true })
    }
    if (subscription) {
      subscription.users++
    } else {
      subscription = { unsubscribe: platform.account.onStatus(follow), users: 1 }
      platform.account
        .getStatus()
        .then((status) => set({ status, loaded: true }))
        .catch((err) => console.error('Failed to load account status', err))
    }
    let connected = true
    return () => {
      if (!connected || !subscription) return
      connected = false
      if (--subscription.users === 0) {
        subscription.unsubscribe()
        subscription = null
      }
    }
  },

  signIn: (input) => platform.account.signIn(input),
  providers: () => platform.account.providers(),
  signInWithGoogle: () => platform.account.signInWithGoogle(),
  cancelGoogleSignIn: () => platform.account.cancelGoogleSignIn(),
  completeSignIn: (choice) => platform.account.completeSignIn(choice),
  cancelSignIn: () => platform.account.cancelSignIn(),
  signUp: (input) => platform.account.signUp(input),
  signOut: () => platform.account.signOut(),
  syncNow: () => platform.account.syncNow(),
  exportData: () => platform.account.exportData(),
  listDevices: () => platform.account.listDevices(),
  revokeDevice: (id) => platform.account.revokeDevice(id),
  requestDeletion: () => platform.account.requestDeletion(),
  cancelDeletion: () => platform.account.cancelDeletion(),
  refresh: () => platform.account.refresh()
}))
