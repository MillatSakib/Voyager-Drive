"use client";

import React, { useState } from "react";
import {
  X,
  User,
  Shield,
  ShieldCheck,
  ShieldAlert,
  HardDrive,
  Copy,
  Check,
  Save,
  KeyRound,
  Mail,
  Loader2,
  AlertCircle,
  ExternalLink,
  Plus,
  Eye,
  EyeOff,
  Lock,
  CheckCircle2,
} from "lucide-react";
import { StorageStats } from "@/lib/types";

interface UserProfile {
  id: string;
  email: string;
  name: string;
  role: string;
  totpEnabled: boolean;
}

interface UserSettingsModalProps {
  user: UserProfile | null;
  stats: StorageStats | null;
  onClose: () => void;
  onProfileUpdated: (updatedUser: UserProfile) => void;
  onOpenSectorMap?: () => void;
  onAddBucket?: () => void;
}

export const UserSettingsModal: React.FC<UserSettingsModalProps> = ({
  user,
  stats,
  onClose,
  onProfileUpdated,
  onOpenSectorMap,
  onAddBucket,
}) => {
  const [name, setName] = useState(user?.name || "");
  const [isSavingName, setIsSavingName] = useState(false);
  const [nameSuccess, setNameSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Change password state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [isSavingPassword, setIsSavingPassword] = useState(false);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  // 2FA state
  const [totpEnabled, setTotpEnabled] = useState(Boolean(user?.totpEnabled));
  const [isEnrollingTotp, setIsEnrollingTotp] = useState(false);
  const [enrollData, setEnrollData] = useState<{
    enrollmentToken: string;
    secret: string;
    uri: string;
    recoveryCodes: string[];
  } | null>(null);
  const [verificationCode, setVerificationCode] = useState("");
  const [isVerifyingTotp, setIsVerifyingTotp] = useState(false);
  const [isConfirmingDisable, setIsConfirmingDisable] = useState(false);
  const [disablePassword, setDisablePassword] = useState("");
  const [isDisablingTotp, setIsDisablingTotp] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);

  if (!user) return null;

  const isMandatoryMfaRole = user.role === "owner" || user.role === "admin";

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setIsSavingName(true);
    setError(null);
    setNameSuccess(false);

    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim() }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setNameSuccess(true);
        onProfileUpdated(data.user);
        setTimeout(() => setNameSuccess(false), 3000);
      } else {
        setError(data.error || "Failed to update profile name");
      }
    } catch {
      setError("Failed to connect to server");
    } finally {
      setIsSavingName(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    setPasswordSuccess(null);

    if (!currentPassword) {
      setPasswordError("Please enter your current password");
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError("New password must be at least 8 characters long");
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPasswordError("New passwords do not match");
      return;
    }

    setIsSavingPassword(true);
    try {
      const res = await fetch("/api/auth/password/change", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword,
          newPassword,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setCurrentPassword("");
        setNewPassword("");
        setConfirmNewPassword("");
        setPasswordSuccess(data.message || "Password updated successfully");
        setTimeout(() => setPasswordSuccess(null), 5000);
      } else {
        setPasswordError(data.error || "Failed to update password");
      }
    } catch {
      setPasswordError("Failed to connect to server");
    } finally {
      setIsSavingPassword(false);
    }
  };

  const handleStartEnrollment = async () => {
    setError(null);
    setIsEnrollingTotp(true);
    try {
      const res = await fetch("/api/auth/totp/enroll");
      const data = await res.json();
      if (res.ok && data.ok) {
        setEnrollData(data);
      } else {
        setError(data.error || "Failed to initiate 2FA enrollment");
        setIsEnrollingTotp(false);
      }
    } catch {
      setError("Failed to connect to authentication service");
      setIsEnrollingTotp(false);
    }
  };

  const handleConfirmEnrollment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!enrollData || verificationCode.length !== 6) return;
    setIsVerifyingTotp(true);
    setError(null);

    try {
      const res = await fetch("/api/auth/totp/enroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enrollmentToken: enrollData.enrollmentToken,
          code: verificationCode.trim(),
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setTotpEnabled(true);
        setIsEnrollingTotp(false);
        setEnrollData(null);
        setVerificationCode("");
        onProfileUpdated({ ...user, totpEnabled: true });
      } else {
        setError(data.error || "Invalid 6-digit authenticator code");
      }
    } catch {
      setError("Failed to verify authentication code");
    } finally {
      setIsVerifyingTotp(false);
    }
  };

  const handleDisableTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disablePassword) return;
    setIsDisablingTotp(true);
    setError(null);

    try {
      const res = await fetch("/api/auth/totp/disable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: disablePassword }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setTotpEnabled(false);
        setIsEnrollingTotp(false);
        setIsConfirmingDisable(false);
        setDisablePassword("");
        setEnrollData(null);
        onProfileUpdated({ ...user, totpEnabled: false });
      } else {
        setError(data.error || "Failed to disable 2FA");
      }
    } catch {
      setError("Failed to connect to server");
    } finally {
      setIsDisablingTotp(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-md animate-in fade-in duration-200">
      <div className="relative w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-3xl bg-white dark:bg-zinc-950 border border-slate-200 dark:border-white/10 shadow-2xl p-6 sm:p-8 space-y-6 select-none custom-scrollbar">
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-white/10">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-red-600 to-rose-600 flex items-center justify-center text-white shadow-md shadow-red-600/25">
              <User className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">Account Settings</h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400">Manage your profile, security & credentials</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10 rounded-xl transition-all cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* 1. General Profile Info */}
        <div className="space-y-4">
          <h3 className="text-xs font-bold text-slate-700 dark:text-zinc-300 uppercase tracking-wider">
            General Information
          </h3>

          <form onSubmit={handleSaveName} className="space-y-3">
            <div>
              <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1">
                Display Name
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={isSavingName}
                  placeholder="Enter your name"
                  className="flex-1 px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-red-500 shadow-inner disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={isSavingName || name.trim() === user.name || !name.trim()}
                  className="px-4 py-2 bg-red-600 hover:bg-red-500 text-white rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm shadow-red-600/30 transition-all disabled:opacity-50 cursor-pointer"
                >
                  {isSavingName ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : nameSuccess ? (
                    <Check className="w-3.5 h-3.5 text-white" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>{isSavingName ? "Saving..." : nameSuccess ? "Saved" : "Save"}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 space-y-1">
                <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-slate-400" /> Email Address
                </span>
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">{user.email}</p>
              </div>

              <div className="p-3 rounded-xl bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 space-y-1">
                <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-slate-400" /> Account Role
                </span>
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 capitalize">
                  <span className="px-2 py-0.5 rounded-md text-[10px] bg-red-500/10 text-red-600 dark:text-red-400 font-bold uppercase tracking-wider">
                    {user.role}
                  </span>
                </p>
              </div>
            </div>
          </form>
        </div>

        {/* 1.5 Change Password */}
        <div className="space-y-4 pt-2 border-t border-slate-100 dark:border-white/10">
          <div>
            <h3 className="text-xs font-bold text-slate-700 dark:text-zinc-300 uppercase tracking-wider flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-red-500" />
              <span>Update Password</span>
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
              Change your account password. Other active sessions will be signed out.
            </p>
          </div>

          {passwordError && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{passwordError}</span>
            </div>
          )}

          {passwordSuccess && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs flex items-center gap-2 font-medium">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500" />
              <span>{passwordSuccess}</span>
            </div>
          )}

          <form onSubmit={handleChangePassword} className="space-y-3">
            <div>
              <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1">
                Current Password
              </label>
              <div className="relative flex items-center">
                <input
                  type={showCurrentPassword ? "text" : "password"}
                  required
                  value={currentPassword}
                  onChange={(e) => {
                    setCurrentPassword(e.target.value);
                    setPasswordError(null);
                  }}
                  placeholder="Enter current password"
                  className="w-full px-3.5 pr-10 py-2 rounded-xl bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-red-500 shadow-inner"
                />
                <button
                  type="button"
                  onClick={() => setShowCurrentPassword((prev) => !prev)}
                  className="absolute right-3 text-slate-400 hover:text-slate-700 dark:text-zinc-500 dark:hover:text-zinc-300 cursor-pointer"
                  aria-label={showCurrentPassword ? "Hide current password" : "Show current password"}
                >
                  {showCurrentPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1">
                  New Password (&ge;8 chars)
                </label>
                <div className="relative flex items-center">
                  <input
                    type={showNewPassword ? "text" : "password"}
                    required
                    value={newPassword}
                    onChange={(e) => {
                      setNewPassword(e.target.value);
                      setPasswordError(null);
                    }}
                    placeholder="Minimum 8 characters"
                    className="w-full px-3.5 pr-10 py-2 rounded-xl bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-red-500 shadow-inner"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((prev) => !prev)}
                    className="absolute right-3 text-slate-400 hover:text-slate-700 dark:text-zinc-500 dark:hover:text-zinc-300 cursor-pointer"
                    aria-label={showNewPassword ? "Hide new password" : "Show new password"}
                  >
                    {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1">
                  Confirm New Password
                </label>
                <input
                  type={showNewPassword ? "text" : "password"}
                  required
                  value={confirmNewPassword}
                  onChange={(e) => {
                    setConfirmNewPassword(e.target.value);
                    setPasswordError(null);
                  }}
                  placeholder="Re-enter new password"
                  className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-red-500 shadow-inner"
                />
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={isSavingPassword || !currentPassword || !newPassword || !confirmNewPassword}
                className="px-4 py-2 bg-red-600 hover:bg-red-500 text-white rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm shadow-red-600/30 transition-all disabled:opacity-50 cursor-pointer"
              >
                {isSavingPassword ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Updating...</span>
                  </>
                ) : (
                  <>
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>Update Password</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </div>

        {/* 2. Security & Two-Factor Authentication */}
        <div className="space-y-4 pt-2 border-t border-slate-100 dark:border-white/10">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-xs font-bold text-slate-700 dark:text-zinc-300 uppercase tracking-wider">
                Two-Factor Authentication (2FA)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                Protect your cloud drive with an authenticator app (Google Authenticator / Authy)
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span
                className={`text-[11px] font-bold px-2.5 py-1 rounded-lg ${
                  totpEnabled
                    ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20"
                    : "bg-slate-200 dark:bg-white/10 text-slate-600 dark:text-zinc-400"
                }`}
              >
                {totpEnabled ? "Active" : "Disabled"}
              </span>
            </div>
          </div>

          {totpEnabled ? (
            <div className="p-4 rounded-2xl bg-emerald-500/5 dark:bg-emerald-500/10 border border-emerald-500/20 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-slate-900 dark:text-white">2FA is actively protecting your account</h4>
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                      {isMandatoryMfaRole
                        ? "Mandatory Two-Factor Authentication is enforced for owner and administrator accounts."
                        : "You are prompted for a 6-digit verification code upon sign-in."}
                    </p>
                  </div>
                </div>
                {isMandatoryMfaRole ? (
                  <span className="px-3 py-1 rounded-xl text-[11px] font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 whitespace-nowrap self-start sm:self-auto">
                    Mandatory
                  </span>
                ) : !isConfirmingDisable ? (
                  <button
                    type="button"
                    onClick={() => {
                      setIsConfirmingDisable(true);
                      setDisablePassword("");
                      setError(null);
                    }}
                    className="px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 border border-red-500/20 transition-all cursor-pointer whitespace-nowrap self-start sm:self-auto"
                  >
                    Disable 2FA
                  </button>
                ) : null}
              </div>

              {!isMandatoryMfaRole && isConfirmingDisable && (
                <form onSubmit={handleDisableTotp} className="pt-3 border-t border-emerald-500/20 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <input
                    type="password"
                    required
                    value={disablePassword}
                    onChange={(e) => setDisablePassword(e.target.value)}
                    placeholder="Enter current password to disable 2FA"
                    className="flex-1 px-3 py-1.5 rounded-xl bg-white dark:bg-black border border-slate-200 dark:border-white/10 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-red-500"
                    autoFocus
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isDisablingTotp}
                      onClick={() => {
                        setIsConfirmingDisable(false);
                        setDisablePassword("");
                      }}
                      className="px-3 py-1.5 rounded-xl text-xs font-medium bg-slate-100 dark:bg-white/10 text-slate-600 dark:text-zinc-300 hover:bg-slate-200 dark:hover:bg-white/20 disabled:opacity-50 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={isDisablingTotp || !disablePassword}
                      className="px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-red-600 hover:bg-red-500 text-white disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {isDisablingTotp ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Disabling...</span>
                        </>
                      ) : (
                        <span>Confirm Disable</span>
                      )}
                    </button>
                  </div>
                </form>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {!isEnrollingTotp ? (
                <div className="p-4 rounded-2xl bg-amber-500/5 dark:bg-amber-500/10 border border-amber-500/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                      <ShieldAlert className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-slate-900 dark:text-white">2FA is currently disabled</h4>
                      <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                        Enable Two-Factor Authentication to prevent unauthorized access.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleStartEnrollment}
                    className="px-4 py-2 rounded-xl text-xs font-semibold bg-red-600 hover:bg-red-500 text-white shadow-md shadow-red-600/25 transition-all cursor-pointer whitespace-nowrap self-start sm:self-auto"
                  >
                    Enable 2FA Now
                  </button>
                </div>
              ) : (
                <form onSubmit={handleConfirmEnrollment} className="p-4 rounded-2xl bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 space-y-4 shadow-inner">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                      <KeyRound className="w-4 h-4 text-red-500" /> Connect Authenticator App
                    </h4>
                    <button
                      type="button"
                      onClick={() => {
                        setIsEnrollingTotp(false);
                        setEnrollData(null);
                      }}
                      className="text-xs text-slate-400 hover:text-slate-600 dark:hover:text-zinc-300"
                    >
                      Cancel
                    </button>
                  </div>

                  {!enrollData ? (
                    <div className="py-6 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-zinc-400">
                      <Loader2 className="w-4 h-4 animate-spin text-red-500" />
                      <span>Generating 2FA secret &amp; recovery codes...</span>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <p className="text-[11px] text-slate-600 dark:text-zinc-400 leading-relaxed">
                        Enter this secret key in Google Authenticator, 1Password, or Authy:
                      </p>

                      <div className="p-3 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-white/10 flex items-center justify-between">
                        <code className="text-xs font-mono font-bold text-amber-600 dark:text-amber-400 select-all break-all">
                          {enrollData.secret}
                        </code>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(enrollData.secret);
                            setCopiedSecret(true);
                            setTimeout(() => setCopiedSecret(false), 2000);
                          }}
                          className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-white/10 ml-2 cursor-pointer"
                        >
                          {copiedSecret ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
                        </button>
                      </div>

                      {/* Backup Recovery Codes */}
                      <div className="p-3 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-white/10 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] font-bold text-slate-500 dark:text-zinc-400 uppercase tracking-wider">
                            Backup Recovery Codes (Save these!)
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(enrollData.recoveryCodes.join("\n"));
                              setCopiedCodes(true);
                              setTimeout(() => setCopiedCodes(false), 2000);
                            }}
                            className="text-[10px] text-red-500 hover:underline flex items-center gap-1 cursor-pointer"
                          >
                            {copiedCodes ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                            {copiedCodes ? "Copied" : "Copy All"}
                          </button>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5 font-mono text-[10px] text-slate-700 dark:text-zinc-300">
                          {enrollData.recoveryCodes.slice(0, 6).map((c, idx) => (
                            <span key={idx} className="bg-slate-50 dark:bg-black/50 px-2 py-1 rounded">
                              {c}
                            </span>
                          ))}
                        </div>
                      </div>

                      {/* Verification Code Input */}
                      <div className="pt-1">
                        <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300 block mb-1">
                          Enter 6-Digit Code to Confirm
                        </label>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            maxLength={6}
                            value={verificationCode}
                            onChange={(e) => setVerificationCode(e.target.value.replace(/\D/g, ""))}
                            placeholder="000000"
                            className="flex-1 px-3.5 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-white/10 text-center font-mono text-base tracking-widest text-slate-900 dark:text-white focus:outline-none focus:border-red-500"
                          />
                          <button
                            type="submit"
                            disabled={isVerifyingTotp || verificationCode.length !== 6}
                            className="px-5 py-2 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white rounded-xl text-xs font-semibold shadow-md shadow-red-600/30 transition-all disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            {isVerifyingTotp ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>Verifying...</span>
                              </>
                            ) : (
                              <span>Verify &amp; Activate</span>
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </form>
              )}
            </div>
          )}
        </div>

        {/* 3. Account Cloudflare Buckets & Storage */}
        <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-white/10">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-xs font-bold text-slate-700 dark:text-zinc-300 uppercase tracking-wider">
                Cloudflare R2 Storage
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                Every user connects their own Cloudflare R2 bucket credentials
              </p>
            </div>
            <div className="flex items-center gap-2">
              {onAddBucket && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onAddBucket();
                  }}
                  className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white shadow-sm shadow-red-600/25 transition-all flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Bucket</span>
                </button>
              )}
              {onOpenSectorMap && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenSectorMap();
                  }}
                  className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-white/10 hover:bg-red-500/10 text-slate-700 dark:text-slate-300 hover:text-red-500 dark:hover:text-red-400 border border-slate-200 dark:border-white/10 transition-all flex items-center gap-1.5 cursor-pointer"
                >
                  <span>Sector Map</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-red-500/10 text-red-500 flex items-center justify-center">
                <HardDrive className="w-4 h-4" />
              </div>
              <div>
                <span className="text-xs font-bold text-slate-800 dark:text-slate-200 block">
                  {stats ? (stats.bucketName || "0 Active Buckets") : "Loading storage..."}
                </span>
                <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                  {stats
                    ? (stats.bucketsCount ?? 0) === 0
                      ? "No buckets connected"
                      : (stats.activeBucketsCount ?? stats.bucketsCount ?? 0) === 0
                        ? "Buckets unavailable for upload — open Sector Map to test & reconnect"
                        : `${stats.usedFormatted} used of ${stats.totalFormatted}`
                    : "Checking connected R2 buckets..."}
                </span>
              </div>
            </div>
            <div className="text-right">
              <span className="text-xs font-bold text-red-500 font-mono">
                {stats ? `${stats.percentUsed || 0}% full` : "--"}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
