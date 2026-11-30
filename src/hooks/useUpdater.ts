import { useEffect, useMemo, useRef, useState } from 'react';
import pkg from '../../package.json';
import { parseChangelog } from '../domain/changelogParser';
import {
  checkForAppUpdate,
  getAppMeta,
  installAppUpdate,
  stageAppUpdate,
} from '../services/tauriBridge';
import type { AppMetaInfo, UpdateCheckResult, UserSettings } from '../types/coaching';
import type { AppRuntimeState } from '../types/riot';

interface UseUpdaterArgs {
  isTauri: boolean;
  runtimeState: AppRuntimeState;
  updateMode: UserSettings['updateMode'];
}

export function useUpdater({ isTauri, runtimeState, updateMode }: UseUpdaterArgs) {
  const [appMeta, setAppMeta] = useState<AppMetaInfo>({
    version: pkg.version,
    commitSha: 'local',
    logDir: '',
  });
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [stagingUpdate, setStagingUpdate] = useState(false);
  const [stagedUpdateVersion, setStagedUpdateVersion] = useState<string | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(() => {
    try {
      return localStorage.getItem('betterjungler_dismissed_update');
    } catch {
      return null;
    }
  });
  const [whatsNewVersion, setWhatsNewVersion] = useState<string | null>(null);
  const [whatsNewChangelog, setWhatsNewChangelog] = useState<string | null>(null);

  const canInstallUpdateSafely =
    runtimeState.canInstallUpdate ??
    (runtimeState.phase !== 'champ_select' &&
      runtimeState.phase !== 'loading' &&
      runtimeState.phase !== 'in_game' &&
      !runtimeState.liveClientConnected &&
      (runtimeState.gameflowPhase === 'None' ||
        runtimeState.gameflowPhase === 'Lobby' ||
        runtimeState.gameflowPhase === 'EndOfGame'));

  const safeUpdateRef = useRef(canInstallUpdateSafely);
  useEffect(() => {
    safeUpdateRef.current = canInstallUpdateSafely;
  }, [canInstallUpdateSafely]);

  const updateModeRef = useRef(updateMode);
  useEffect(() => {
    updateModeRef.current = updateMode;
  }, [updateMode]);

  useEffect(() => {
    let active = true;
    void getAppMeta()
      .then((meta) => {
        if (!active) return;
        setAppMeta(meta);
        try {
          const lastSeenKey = 'betterjungler_last_seen_version';
          const lastSeen = localStorage.getItem(lastSeenKey);
          if (lastSeen && lastSeen !== meta.version) {
            setWhatsNewVersion(meta.version);
          } else if (!lastSeen) {
            localStorage.setItem(lastSeenKey, meta.version);
          }
        } catch {
          // Ignore storage errors in restricted environments
        }
      })
      .catch((err) => {
        if (active) {
          setUpdateError(
            err instanceof Error ? err.message : 'Unable to load app metadata.'
          );
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!whatsNewVersion || whatsNewChangelog !== null) return;
    let active = true;
    void import('../../CHANGELOG.md?raw').then((mod) => {
      if (active) setWhatsNewChangelog(mod.default);
    });
    return () => {
      active = false;
    };
  }, [whatsNewVersion, whatsNewChangelog]);

  useEffect(() => {
    if (!isTauri) return;
    const runIdleCheck = () => {
      if (!safeUpdateRef.current) return;
      void checkForAppUpdate()
        .then((res) => {
          setUpdateInfo(res);
          if (
            res.available &&
            res.latestVersion &&
            updateModeRef.current === 'install_on_quit'
          ) {
            void stageAppUpdate()
              .then((ver) => setStagedUpdateVersion(ver))
              .catch(() => {});
          }
        })
        .catch(() => {});
    };
    const bootTimer = window.setTimeout(runIdleCheck, 30_000);
    const periodicTimer = window.setInterval(runIdleCheck, 6 * 60 * 60 * 1000);
    return () => {
      window.clearTimeout(bootTimer);
      window.clearInterval(periodicTimer);
    };
  }, [isTauri]);

  async function handleCheckUpdate() {
    setCheckingUpdate(true);
    setUpdateError(null);
    try {
      const res = await checkForAppUpdate();
      setUpdateInfo(res);
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : 'Unable to check for updates.');
    } finally {
      setCheckingUpdate(false);
    }
  }

  async function handleInstallUpdate() {
    if (!canInstallUpdateSafely) return;
    setInstallingUpdate(true);
    setUpdateError(null);
    try {
      await installAppUpdate();
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : 'Unable to install update.');
    } finally {
      setInstallingUpdate(false);
    }
  }

  async function handleStageUpdate() {
    setStagingUpdate(true);
    setUpdateError(null);
    try {
      const version = await stageAppUpdate();
      setStagedUpdateVersion(version);
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : 'Unable to stage update.');
    } finally {
      setStagingUpdate(false);
    }
  }

  function handleDismissWhatsNew() {
    if (!whatsNewVersion) return;
    try {
      localStorage.setItem('betterjungler_last_seen_version', whatsNewVersion);
    } catch {
      // ignore
    }
    setWhatsNewVersion(null);
  }

  function handleDismissUpdatePill(version: string) {
    setDismissedUpdateVersion(version);
    try {
      localStorage.setItem('betterjungler_dismissed_update', version);
    } catch {
      // ignore
    }
  }

  const whatsNewEntry = useMemo(() => {
    if (!whatsNewVersion || !whatsNewChangelog) return null;
    const parsed = parseChangelog(whatsNewChangelog);
    return parsed.find((entry) => entry.version === whatsNewVersion) ?? null;
  }, [whatsNewVersion, whatsNewChangelog]);

  return {
    appMeta,
    updateInfo,
    checkingUpdate,
    installingUpdate,
    stagingUpdate,
    stagedUpdateVersion,
    updateError,
    dismissedUpdateVersion,
    whatsNewVersion,
    whatsNewEntry,
    canInstallUpdateSafely,
    safeUpdateRef,
    handleCheckUpdate,
    handleInstallUpdate,
    handleStageUpdate,
    handleDismissWhatsNew,
    handleDismissUpdatePill,
  };
}
