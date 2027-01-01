import { scrubKitWording } from '../chain/rpc-plain-error';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent } from 'react';

import { SEND_IN_PROGRESS_MESSAGE } from '../chain/pending-sends';
import { readOracleSelection } from '../chain/reads';
import { pendingSendsOf } from '../chain/pending-sends';
import { LaunchError, ORCA_PRICE_SOURCE_TEXT, formatUsd, type LaunchEnvironment } from '../launch/flow';
import { prepareLaunchImage, type PreparedImage } from '../launch/image';
import { MAX_IMAGE_BYTES, NAME_MAX_BYTES, SYMBOL_MAX_BYTES, validateLaunchForm, type LaunchFormInput } from '../launch/metadata';
import {
  MAX_STORED_ATTEMPTS_PER_DRAFT,
  MSG_LIVE,
  MSG_SENT_UNKNOWN,
  MSG_TOO_SLOW,
  WALLET_KEEP_MINIMUM_LAMPORTS,
  createLaunchDraft,
  describeLaunchProblem,
  estimateLaunchCost,
  followLaunch,
  launchOneButton,
  recoverLaunch,
  trackSentLaunch,
  type LaunchDraft,
  type LaunchProblem,
  type LaunchStage,
} from '../launch/one-button';
import {
  DATA_ITEM_OVERHEAD_BYTES,
  ESTIMATED_LAUNCH_RENT_LAMPORTS,
  LAUNCH_ACCOUNTS,
  LAUNCH_NETWORK_FEE_ESTIMATE_LAMPORTS,
  METAPLEX_METADATA_FEE_LAMPORTS,
  splitSimulatedRent,
  type LaunchSolCost,
} from '../launch/cost';
import { formatZecAtoms, getRegistryEntryForThreshold } from '../policy/selector';
import { formatTokenAmount } from '../trade/amount';
import type { CreatorSigner, WalletController } from '../wallet/wallet';
import { createGraduationEnvironment, createLaunchEnvironment, type AppEnvironment } from './environment';
import { useSendReadiness } from './pending-sends-storage';
import { canonicalizeLinkInput } from './link-input';
import { OracleSummary, type OracleRead } from './OracleSummary';
import { useSessionRpc } from './SessionRpc';
import { PendingStorageBlocked } from './ui';

export type LaunchStatus =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'working'; stage: LaunchStage | 'confirming'; text: string; actor: 'you' | 'zkfun' }>
  | Readonly<{ kind: 'live'; mint: string }>
  | Readonly<{ kind: 'problem'; problem: LaunchProblem }>;

const IDLE: LaunchStatus = { kind: 'idle' };
export const WARM_MIN_INTERVAL_MS = 60_000;
export const COST_DEBOUNCE_MS = 1_500;

export function nextStepText(problem: LaunchProblem): string | null {
  if (/^Not enough (ZEC|SOL)/.test(problem.text)) return 'Add funds to this wallet, then press Launch. Your wallet asks once.';
  switch (problem.button) {
    case 'Try again':
      return 'Press Try again; your wallet asks once more.';
    case 'Launch':
      return /^Cancelled/.test(problem.text) ? 'Press Launch when you are ready; your wallet asks once.' : 'Press Launch; your wallet asks once more.';
    case 'Check again':
      return 'Press Check again. Your wallet is not asked and nothing new is sent.';
    default:
      return null;
  }
}

export const STAGE_TEXT: Readonly<Record<LaunchStage | 'confirming', string>> = {
  preparing: 'Preparing your launch…',
  wallet: 'Approve in',
  storing: 'Storing your picture and details…',
  sending: 'Sending…',
  refused: 'Solana refused it. Making sure nothing was sent…',
  confirming: 'Waiting for Solana to confirm…',
};

export function pickOneImage(files: ArrayLike<File> | null | undefined): Readonly<{ file: File } | { error: string }> {
  const list = files ? Array.from(files) : [];
  if (list.length === 0) return { error: 'No file was dropped.' };
  if (list.length > 1) return { error: 'Drop one image at a time.' };
  const file = list[0]!;
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return { error: 'That file is not an image zkfun can use. Use PNG, JPEG, WebP or GIF.' };
  return { file };
}

const hasFiles = (event: Readonly<{ dataTransfer: DataTransfer | null }>) => Array.from(event.dataTransfer?.types ?? []).includes('Files');

export type LaunchDevToolsProps = Readonly<{
  env: LaunchEnvironment;
  signer: CreatorSigner | null;
  status: LaunchStatus;
  oracleView: Readonly<Record<string, unknown>> | null;
  log: readonly string[];
}>;

function useTouchPrimary(): boolean {
  const query = '(hover: none), (pointer: coarse)';
  const [touch, setTouch] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(query);
    const update = () => setTouch(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);
  return touch;
}

export function LaunchPanel({ wallet, environment }: { wallet: WalletController; environment: AppEnvironment }) {
  const walletState = useSyncExternalStore(wallet.subscribe, wallet.getState);
  const { user: userRpc } = useSessionRpc();
  const env = useMemo(() => createLaunchEnvironment(environment, userRpc), [environment, userRpc]);
  const graduation = useMemo(() => createGraduationEnvironment(environment, userRpc).graduation, [environment, userRpc]);
  const readiness = useSendReadiness(env, pendingSendsOf(env));
  const storageOk = readiness === 'ok';
  const [form, setForm] = useState<LaunchFormInput>({ name: '', symbol: '', description: '', message: '', website: '', x: '', telegram: '' });
  const [image, setImage] = useState<(PreparedImage & { url: string; sourceType: string }) | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [dropOver, setDropOver] = useState(false);
  const [turboFreeMax, setTurboFreeMax] = useState<number | null | 'error'>(null);
  const imageInput = useRef<HTMLInputElement | null>(null);
  const touchPrimary = useTouchPrimary();
  const [status, setStatus] = useState<LaunchStatus>(IDLE);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [oracleView, setOracleView] = useState<Readonly<Record<string, unknown>> | null>(null);
  const [oracleRead, setOracleRead] = useState<OracleRead | null>(null);
  const [oracleLoading, setOracleLoading] = useState(false);
  const [costBox, setCostBox] = useState<Readonly<{ wallet: string; key: string; value: LaunchSolCost }> | null>(null);
  const draftRef = useRef<LaunchDraft | null>(null);
  const warmedAt = useRef(0);
  const launchLocked = useRef(false);
  const note = (line: string) => setLog((l) => [...l.slice(-60), `${new Date().toISOString().slice(11, 19)} ${line}`]);

  const launchForm = useMemo<LaunchFormInput>(
    () => ({ ...form, website: canonicalizeLinkInput('website', form.website ?? ''), x: canonicalizeLinkInput('x', form.x ?? ''), telegram: canonicalizeLinkInput('telegram', form.telegram ?? '') }),
    [form],
  );
  const validation = validateLaunchForm(launchForm);
  const signer = walletState.status === 'connected' ? wallet.getSigner() : null;
  const officialAvailable = environment.policy !== null;
  const LaunchTools = environment.developerTools?.LaunchTools ?? null;

  const resetAfterEdit = (next: LaunchFormInput) => {
    setForm(next);
    draftRef.current = null;
    setStatus((s) => (s.kind === 'working' ? s : IDLE));
  };

  const imageSeq = useRef(0);
  const onImage = async (file: File | undefined) => {
    if (busy || launchLocked.current) return;
    const seq = ++imageSeq.current;
    resetAfterEdit(form);
    if (image) URL.revokeObjectURL(image.url);
    setImage(null);
    setImageError(null);
    if (!file) return;
    try {
      const prepared = await prepareLaunchImage(file);
      if (seq !== imageSeq.current || launchLocked.current) return;
      setImage({ ...prepared, sourceType: file.type, url: URL.createObjectURL(new Blob([new Uint8Array(prepared.bytes)], { type: prepared.mime })) });
      setTurboFreeMax(null);
      void env.turbo.info().then(
        (info) => setTurboFreeMax(info.freeItemMaxBytes),
        () => setTurboFreeMax('error'),
      );
    } catch (e) {
      if (seq === imageSeq.current) setImageError(e instanceof Error ? e.message : String(e));
    }
  };
  const takeImage = (files: ArrayLike<File> | null | undefined) => {
    const picked = pickOneImage(files);
    if ('error' in picked) return setImageError(picked.error);
    void onImage(picked.file);
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDropOver(false);
    if (busy) return;
    takeImage(event.dataTransfer?.files);
  };
  const dragProps = {
    onDragEnter: (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDropOver(true);
    },
    onDragOver: (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      setDropOver(true);
    },
    onDragLeave: () => setDropOver(false),
    onDrop,
  };
  useEffect(() => {
    const stop = (event: globalThis.DragEvent) => {
      if (event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files')) event.preventDefault();
    };
    const paste = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
      if (files.length === 0 || busy) return;
      event.preventDefault();
      takeImage(files);
    };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
      window.removeEventListener('paste', paste);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, image]);

  const readOracleView = async () => {
    const selection = await readOracleSelection(env.chain);
    if (selection.status === 'unavailable') {
      setOracleRead({ error: scrubKitWording(selection.detail), readAtMs: Date.now() });
      throw new Error(selection.detail);
    }
    setOracleRead({ selection, readAtMs: Date.now() });
    const entry = getRegistryEntryForThreshold(environment.registry, selection.thresholdAtoms);
    setOracleView({
      source: ORCA_PRICE_SOURCE_TEXT,
      status: selection.status,
      reason: selection.status === 'fallback' ? selection.reason : null,
      zecReferencePriceUsd: selection.status === 'fallback' ? 'not used (fallback)' : formatUsd(selection.usdPerZec),
      graduationThresholdZec: formatZecAtoms(selection.thresholdAtoms),
      config: entry.configAddress ?? 'not created on this network yet',
      warning: selection.status === 'stale-grace' ? selection.warning : undefined,
    });
    return selection;
  };
  const refreshOracle = async () => {
    setOracleLoading(true);
    try {
      await readOracleView();
    } catch (e) {
      setOracleRead({ error: scrubKitWording(e instanceof Error ? e.message : String(e)), readAtMs: Date.now() });
    } finally {
      setOracleLoading(false);
    }
  };
  const warm = (force = false) => {
    if (!officialAvailable) return;
    if (!force && Date.now() - warmedAt.current < WARM_MIN_INTERVAL_MS) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    warmedAt.current = Date.now();
    void refreshOracle();
  };
  useEffect(() => {
    warm(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [env]);

  const thresholdAtoms = oracleRead && 'selection' in oracleRead ? oracleRead.selection.thresholdAtoms : null;
  const ready = officialAvailable && signer !== null && validation.ok && image !== null;
  const wasReady = useRef(false);
  useEffect(() => {
    if (ready && !wasReady.current) warm();
    wasReady.current = ready;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const costKey = ready && thresholdAtoms !== null && validation.ok ? `${signer!.address}|${validation.value.name}|${validation.value.symbol}|${thresholdAtoms}` : null;
  useEffect(() => {
    if (costKey === null || !validation.ok || !signer || thresholdAtoms === null) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      estimateLaunchCost(env, graduation, { creator: signer.address, name: validation.value.name, symbol: validation.value.symbol, thresholdAtoms }).then(
        (cost) => {
          if (!cancelled) setCostBox({ wallet: signer.address, key: costKey!, value: cost });
        },
        () => undefined,
      );
    }, COST_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [costKey, env]);

  const walletAddress = signer?.address ?? null;
  const checkEarlier = async () => {
    if (walletAddress === null || !officialAvailable) return;
    try {
      const earlier = await recoverLaunch(env, walletAddress);
      if (earlier.status === 'landed') setStatus({ kind: 'problem', problem: { text: MSG_LIVE, button: 'Open token', tone: 'notice', mint: earlier.mint } });
      else if (earlier.status === 'unknown') setStatus({ kind: 'problem', problem: { text: MSG_SENT_UNKNOWN, button: 'Check again', tone: 'notice' } });
      else if (earlier.status === 'busy') setStatus({ kind: 'problem', problem: { text: SEND_IN_PROGRESS_MESSAGE, button: 'Check again', tone: 'notice' } });
      else setStatus((s) => (s.kind === 'problem' && s.problem.button === 'Check again' ? IDLE : s));
    } catch {}
  };
  useEffect(() => {
    void checkEarlier();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [env, walletAddress]);

  const walletName = walletState.status === 'connected' ? (signer?.walletName ?? 'your wallet') : 'your wallet';
  const onStage = (stage: LaunchStage) => {
    const text = stage === 'wallet' ? `Approve in ${walletName}` : STAGE_TEXT[stage];
    setStatus({ kind: 'working', stage, text, actor: stage === 'wallet' ? 'you' : 'zkfun' });
    note(text);
  };

  const onLaunch = async () => {
    if (!signer || !image || !validation.ok || !officialAvailable || launchLocked.current) return;
    launchLocked.current = true;
    setBusy(true);
    onStage('preparing');
    try {
      const old = draftRef.current;
      if (old !== null && (old.creator !== signer.address || (old.storedAttempts ?? 0) >= MAX_STORED_ATTEMPTS_PER_DRAFT)) draftRef.current = null;
      draftRef.current ??= await createLaunchDraft({ form: launchForm, image: { bytes: image.bytes, mime: image.mime }, creator: signer.address });
      const sent = await launchOneButton(env, draftRef.current, signer, { shownThresholdAtoms: thresholdAtoms, onStage });
      setStatus({ kind: 'working', stage: 'confirming', text: STAGE_TEXT.confirming, actor: 'zkfun' });
      const result = await followLaunch(env, sent);
      note(`launch ${sent.signature}: ${result}`);
      if (result === 'confirmed') {
        void trackSentLaunch(env, sent);
        setStatus({ kind: 'live', mint: sent.mint });
        location.hash = `#/token/${sent.mint}`;
      } else if (result === 'failed') {
        setStatus({ kind: 'problem', problem: describeLaunchProblem(new LaunchError('transaction-failed', 'failed')) });
      } else if (result === 'expired') {
        setStatus({ kind: 'problem', problem: { text: MSG_TOO_SLOW, button: 'Launch', tone: 'notice' } });
      } else {
        setStatus({ kind: 'problem', problem: { text: MSG_SENT_UNKNOWN, button: 'Check again', tone: 'notice' } });
      }
    } catch (e) {
      const problem = describeLaunchProblem(e);
      note(`${e instanceof LaunchError ? e.code : 'error'}: ${problem.text}`);
      setStatus({ kind: 'problem', problem });
      if (e instanceof LaunchError && e.code === 'threshold-moved') warm(true);
    } finally {
      launchLocked.current = false;
      setBusy(false);
    }
  };

  const problem = status.kind === 'problem' ? status.problem : null;
  const buttonLabel = busy ? 'Launching…' : (problem?.button ?? 'Launch token');
  const onButton = () => {
    if (problem?.button === 'Check again') {
      note('checking the earlier launch');
      void checkEarlier();
      return;
    }
    if (problem?.button === 'Open token' && problem.mint) {
      location.hash = `#/token/${problem.mint}`;
      return;
    }
    void onLaunch();
  };
  const buttonDisabled =
    busy || !officialAvailable || !storageOk || (problem?.button === 'Check again' || problem?.button === 'Open token' ? false : !signer || !validation.ok || !image);

  const sol = (lamports: bigint) => `${formatTokenAmount(lamports, 9)} SOL`;
  const estimatedSol = LAUNCH_NETWORK_FEE_ESTIMATE_LAMPORTS + ESTIMATED_LAUNCH_RENT_LAMPORTS + METAPLEX_METADATA_FEE_LAMPORTS;
  const solApprox = (lamports: bigint) => `≈ ${(Number(lamports) / 1e9).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')} SOL`;
  const kb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const exactCost = costBox !== null && costBox.wallet === walletAddress ? costBox.value : null;
  const costFresh = costBox !== null && costBox.key === costKey;
  const exactSol = exactCost?.totalLamports ?? null;
  const simulatedRent = exactCost?.rentLamports != null ? splitSimulatedRent(exactCost.rentLamports) : null;
  const storageFree = image !== null && typeof turboFreeMax === 'number' ? image.bytes.length + DATA_ITEM_OVERHEAD_BYTES <= turboFreeMax : null;
  const selectedThreshold = thresholdAtoms !== null ? formatZecAtoms(thresholdAtoms) : null;

  const field = (
    key: keyof LaunchFormInput,
    label: string,
    options: Readonly<{ multiline?: boolean; placeholder?: string; link?: 'website' | 'x' | 'telegram'; hint?: string; maxBytes?: number }> = {},
  ) => {
    const id = `launch-field-${key}`;
    const saved = options.link && validation.ok ? validation.value.links[options.link] : null;
    const used = options.maxBytes !== undefined ? new TextEncoder().encode(form[key] ?? '').length : null;
    const rawError = !validation.ok ? validation.errors[key] : undefined;
    const error = rawError && options.maxBytes !== undefined && /bytes$/.test(rawError) ? `Too long: up to ${options.maxBytes} plain letters or digits fit. Emoji and accented letters count as 2–4 each.` : rawError;
    return (
      <div className="zk-field">
        <span className="zk-field-label">
          <label htmlFor={id}>{label}</label>
          {used !== null && used > 0 && (
            <span className="zk-field-count" data-testid={`launch-${key}-count`} data-over={used > options.maxBytes! ? 'true' : undefined} aria-hidden="true">
              {used}/{options.maxBytes}
            </span>
          )}
        </span>
        {options.multiline ? (
          <textarea id={id} data-testid={`launch-${key}`} value={form[key] ?? ''} disabled={busy} onChange={(e) => resetAfterEdit({ ...form, [key]: e.target.value })} rows={3} />
        ) : (
          <input
            id={id}
            data-testid={`launch-${key}`}
            value={form[key] ?? ''}
            placeholder={options.placeholder}
            disabled={busy}
            autoComplete="off"
            spellCheck={options.link ? false : undefined}
            onChange={(e) => resetAfterEdit({ ...form, [key]: e.target.value })}
          />
        )}
        {options.hint && <span className="zk-field-hint">{options.hint}</span>}
        {saved && saved !== (form[key] ?? '').trim() && (
          <span className="zk-small zk-muted" data-testid={`launch-${key}-saved`}>
            Will be saved as {saved}
          </span>
        )}
        {error && form[key] !== '' && (
          <span role="alert" className="zk-field-error">
            {error}
          </span>
        )}
      </div>
    );
  };

  const workingStage = status.kind === 'working' ? status.stage : null;
  const progress = workingStage === 'preparing' ? 20 : workingStage === 'wallet' ? 40 : workingStage === 'storing' ? 65 : workingStage === 'sending' ? 85 : workingStage === 'confirming' ? 95 : 0;

  return (
    <section aria-labelledby="launch-heading" style={{ marginTop: 8 }}>
      <h2 id="launch-heading" className="zk-small zk-muted" style={{ position: 'absolute', left: -9999 }}>
        Create your token
      </h2>
      <p data-testid="launch-environment" className={officialAvailable ? 'zk-small zk-muted' : 'zk-alert'}>
        {officialAvailable
          ? `Network: ${environment.label}.`
          : `Preview only on ${environment.label}: zkfun's launch policy and configs are not published here yet, so nothing can be uploaded or launched.`}
      </p>
      {officialAvailable && !storageOk && <PendingStorageBlocked testId="launch-storage-blocked" reason={readiness} />}

      <div className="zk-launch-grid">
        <div data-testid="launch-token-info">
          <div className="zk-form-group">
            <div className="zk-form-group-head">
              <h3>1 · Your token</h3>
              <span className="zk-tag zk-tag-permanent">Permanent after launch</span>
            </div>
            <div className="zk-drop-area" data-testid="launch-drop-area" data-over={dropOver ? 'true' : 'false'} {...dragProps}>
              {image ? (
                <span data-testid="launch-image-preview" className="zk-row" style={{ alignItems: 'flex-start' }}>
                  <button type="button" className="zk-image-button" data-testid="launch-image-pick" aria-label="Change image" title="Change image" disabled={busy} onClick={() => imageInput.current?.click()}>
                    <img className="zk-img" src={image.url} alt="Token image preview" width={96} height={96} />
                    <span className="zk-image-button-label" aria-hidden="true">Change</span>
                  </button>
                  <span className="zk-small zk-image-facts">
                    <span data-testid="launch-image-original">
                      Original: {kb(image.sourceBytes)} ({image.sourceType.replace('image/', '').toUpperCase()})
                    </span>
                    <span data-testid="launch-image-stored">
                      Stored version: {kb(image.bytes.length)} {image.mime.replace('image/', '').toUpperCase()}, {image.width}×{image.height}
                    </span>
                    <span data-testid="launch-image-quote">
                      Storage:{' '}
                      {turboFreeMax === null
                        ? 'checking Turbo…'
                        : turboFreeMax === 'error'
                          ? 'Turbo could not be reached; checked again when you launch'
                          : image.bytes.length + DATA_ITEM_OVERHEAD_BYTES <= turboFreeMax
                            ? `expected free (Turbo’s current free limit is ${kb(turboFreeMax)} per item)`
                            : `over Turbo’s current free limit (${kb(turboFreeMax)}); the launch will stop before your wallet opens`}
                    </span>
                    {image.sourceType === 'image/gif' && <span data-testid="launch-image-gif">Animated GIFs are stored as a still image (the first frame).</span>}
                    <button
                      type="button"
                      className="zk-btn-sm"
                      data-testid="launch-image-remove"
                      disabled={busy}
                                            onClick={() => {
                        URL.revokeObjectURL(image.url);
                        setImage(null);
                        setTurboFreeMax(null);
                        setImageError(null);
                        resetAfterEdit(form);
                      }}
                    >
                      Remove image
                    </button>
                  </span>
                </span>
              ) : (
                <button type="button" className="zk-drop" data-testid="launch-image-pick" data-over={dropOver ? 'true' : 'false'} disabled={busy} onClick={() => imageInput.current?.click()}>
                  {dropOver ? 'Drop it here' : touchPrimary ? 'Tap to choose an image' : 'Drop an image here, or click to choose'}
                </button>
              )}
              <span className="zk-drop-hint">
                {image ? 'Change image' : 'Image'}: drop one here, paste it, or choose a file. PNG, JPEG, WebP or GIF, up to 10 MB. Resized to at most 512 px and compressed in your browser to {kb(MAX_IMAGE_BYTES)} or less; only that
                version is stored.
                <input
                  ref={imageInput}
                  className="zk-sr-only"
                  data-testid="launch-image"
                  aria-label="Token image file"
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  disabled={busy}
                  onChange={(e) => {
                    takeImage(e.target.files);
                    e.target.value = '';
                  }}
                />
              </span>
            </div>
            {imageError && (
              <p role="alert" className="zk-field-error" data-testid="launch-image-error">
                {imageError}
              </p>
            )}
            <div className="zk-form-grid">
              {field('name', 'Name', { hint: `Up to ${NAME_MAX_BYTES} characters. Emoji and accented letters take more room.`, maxBytes: NAME_MAX_BYTES })}
              {field('symbol', 'Symbol', { hint: `Up to ${SYMBOL_MAX_BYTES} characters, no spaces.`, maxBytes: SYMBOL_MAX_BYTES })}
            </div>
            {field('description', 'Description (optional)', { multiline: true, hint: 'Up to 500 characters. Shown on the token page.' })}
          </div>

          <div className="zk-form-group">
            <div className="zk-form-group-head">
              <h3>2 · Creator links and message</h3>
              <span className="zk-tag zk-tag-editable">Optional · signed revisions later</span>
            </div>
            {field('message', 'Creator message (optional)', {
              multiline: true,
              hint: 'A short note to holders, shown on the token page (up to 280 characters).',
            })}
            <div className="zk-form-grid">
              {field('website', 'Website', { link: 'website', placeholder: 'example.com or name.sns' })}
              {field('x', 'X', { link: 'x', placeholder: '@username' })}
              {field('telegram', 'Telegram', { link: 'telegram', placeholder: '@channel' })}
            </div>
            <p className="zk-field-hint" style={{ margin: 0 }} data-testid="launch-revisions-note">
              What you enter here is stored permanently with the launch. Later, your creator wallet can publish signed revisions of these links and the message from the token
              page; nothing is overwritten and every earlier version stays visible. A Web3 name such as name.sns opens only in browsers that resolve it.
            </p>
          </div>

          <section className="zk-form-group" data-testid="launch-auto" aria-labelledby="launch-auto-heading">
            <div className="zk-form-group-head">
              <h3 id="launch-auto-heading">3 · Launch</h3>
              <span className="zk-small zk-muted">
                {walletState.status === 'connected' ? (signer ? `Wallet ${signer.address.slice(0, 4)}…${signer.address.slice(-4)}` : 'This wallet cannot sign version-0 transactions') : 'Connect a wallet to launch'}
              </span>
            </div>
            <div className="zk-launch-cost" data-testid="launch-cost-line" data-exact={exactSol !== null ? 'true' : 'false'}>
              <div className="zk-launch-cost-line">
                <span>Cost</span>
                <b data-testid="launch-cost-zec">0.001 ZEC</b>
                <span>+</span>
                <b data-testid="launch-cost-sol-line">{exactSol !== null ? sol(exactSol) : solApprox(estimatedSol)}</b>
                <span className="zk-small zk-muted" data-testid="launch-cost-kind">
                  {exactSol !== null ? (costFresh ? 'exact for your wallet' : 'exact for your wallet, updating…') : 'estimate (exact once your wallet is connected and the form is filled)'}
                </span>
              </div>
              <p className="zk-launch-cost-note">
                0.001 ZEC is zkfun’s launch fee. The SOL is Solana’s network fee, account deposits and Metaplex’s fee; none of it goes to zkfun. Picture and details storage:{' '}
                {storageFree === null ? 'checked when you launch' : storageFree ? 'free' : 'not free right now'}. You approve once in your wallet. Keep at least {sol(WALLET_KEEP_MINIMUM_LAMPORTS)} in the wallet afterwards (Solana requires it).
              </p>
            </div>
            <div className="zk-launch-wallet-row">
              {problem?.button === 'Open token' && problem.mint ? (
                <a className="zk-btn zk-btn-primary" data-testid="launch-auto-start" href={`#/token/${problem.mint}`}>
                  {buttonLabel}
                </a>
              ) : (
                <button
                  className="zk-btn zk-btn-primary"
                  data-testid="launch-auto-start"
                  disabled={buttonDisabled}
                  onClick={onButton}
                  onMouseEnter={() => warm()}
                  onFocus={() => warm()}
                >
                  {buttonLabel}
                </button>
              )}
            </div>
            <p className="zk-launch-status" role="status" aria-live="polite" data-testid="launch-status" data-kind={status.kind} data-tone={problem?.tone} data-stage={workingStage ?? undefined}>
              {status.kind === 'working' &&
                (status.stage === 'wallet' ? (
                  <span className="zk-launch-wallet" data-testid="launch-wallet-prompt">
                    <span className="zk-launch-dot" aria-hidden="true" />
                    {status.text}
                  </span>
                ) : (
                  status.text
                ))}
              {status.kind === 'live' && 'Your token is live.'}
              {status.kind === 'problem' && status.problem.text}
            </p>
            {problem !== null && nextStepText(problem) !== null && (
              <p className="zk-launch-next" data-testid="launch-next">
                {nextStepText(problem)}
              </p>
            )}
            {status.kind === 'working' && (
              <div className="zk-launch-progress" aria-hidden="true">
                <span style={{ width: `${progress}%` }} />
              </div>
            )}
          </section>
        </div>

        <aside data-testid="launch-terms" aria-labelledby="launch-terms-heading" style={{ display: 'grid', gap: 22 }}>
          <div className="zk-cost" data-testid="launch-cost">
            <h3 id="launch-terms-heading">What you pay</h3>
            <table>
              <tbody>
                <tr>
                  <td>
                    zkfun launch fee
                    <span className="zk-cost-who">zkfun’s product fee, paid once in the launch transaction</span>
                  </td>
                  <td data-testid="launch-cost-zkfun">0.001 ZEC</td>
                </tr>
                <tr>
                  <td>
                    Solana and Metaplex costs
                    <span className="zk-cost-who">Network fee, account deposit and Metaplex’s metadata fee. None of it is paid to zkfun.</span>
                  </td>
                  <td data-testid="launch-cost-sol">
                    {exactSol !== null ? (
                      sol(exactSol)
                    ) : (
                      <>
                        <span className="zk-estimate">Estimate</span> {solApprox(estimatedSol)}
                      </>
                    )}
                  </td>
                </tr>
                <tr className="zk-cost-sub-row">
                  <td colSpan={2}>
                    <details data-testid="launch-cost-breakdown">
                      <summary>What this includes</summary>
                      <table className="zk-cost-sub">
                        <tbody>
                          <tr>
                            <td>
                              Network fee
                              <span className="zk-cost-who">Paid to Solana validators</span>
                            </td>
                            <td data-testid="launch-cost-network">{exactCost ? sol(exactCost.networkFeeLamports) : `≈ ${sol(LAUNCH_NETWORK_FEE_ESTIMATE_LAMPORTS)}`}</td>
                          </tr>
                          <tr>
                            <td>
                              Account deposit
                              <span className="zk-cost-who">
                                Solana’s rent for the {LAUNCH_ACCOUNTS.length} accounts a launch creates (token mint, pool, two vaults, metadata). It stays in those accounts for the
                                token’s life and is not returned.
                              </span>
                            </td>
                            <td data-testid="launch-cost-rent">
                              {simulatedRent !== null ? sol(simulatedRent.rentLamports) : <span title={`At Solana’s current rent rate: ${sol(ESTIMATED_LAUNCH_RENT_LAMPORTS)}`}>{solApprox(ESTIMATED_LAUNCH_RENT_LAMPORTS)}</span>}
                            </td>
                          </tr>
                          <tr>
                            <td>
                              Metaplex metadata fee
                              <span className="zk-cost-who">Metaplex’s fixed protocol fee for creating token metadata (name, symbol, image link). Not refundable.</span>
                            </td>
                            <td data-testid="launch-cost-metaplex">{simulatedRent !== null ? sol(simulatedRent.metaplexFeeLamports) : solApprox(METAPLEX_METADATA_FEE_LAMPORTS)}</td>
                          </tr>
                        </tbody>
                      </table>
                    </details>
                  </td>
                </tr>
                <tr>
                  <td>
                    Arweave permanent storage
                    <span className="zk-cost-who">Your image, token details and launch record. Free at Turbo today; if it is not free the launch stops before your wallet opens.</span>
                  </td>
                  <td data-testid="launch-terms-storage">{storageFree === null ? <span className="zk-cost-pending">Checked when you launch</span> : storageFree ? 'Free' : 'Not free'}</td>
                </tr>
                <tr className="zk-cost-total">
                  <td>Total</td>
                  <td data-testid="launch-cost-total" className="zk-cost-total-value">
                    {exactSol !== null ? (
                      <span className="zk-cost-amount">
                        <span className="zk-nowrap">0.001 ZEC</span> + <span className="zk-nowrap">{sol(exactSol)}</span>
                      </span>
                    ) : (
                      <>
                        <span className="zk-estimate">Estimate</span>{' '}
                        <span className="zk-cost-amount">
                          <span className="zk-nowrap">0.001 ZEC</span> + <span className="zk-nowrap">{solApprox(estimatedSol)}</span>
                        </span>
                      </>
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
            <p className="zk-small zk-muted" style={{ margin: '10px 0 0' }} data-testid="launch-fee-reason">
              Why a launch fee: it is how zkfun is paid. A visible product fee instead of ads, tracking or selling data.
            </p>
            <p className="zk-small zk-dim" style={{ margin: '6px 0 0' }} data-testid="launch-cost-basis">
              {exactCost === null
                ? 'Amounts marked Estimate are for a normal launch at Solana’s current rent rate and Metaplex’s current fee. The exact amount comes from simulating your launch transaction once your wallet is connected and the form is filled.'
                : 'SOL amounts are from simulating your launch transaction just now; the total is exact.'}
            </p>
          </div>

          <div>
            <h3>What a zkfun launch means</h3>
            <ul className="zk-facts" data-testid="launch-facts">
              <li>You start with 0 tokens. No hidden buy can be added to the launch; you can buy afterwards like anyone.</li>
              <li>Supply is fixed at 1 billion. Mint and freeze authority are revoked.</li>
              <li>Fees are fixed: 1.25% per trade on the curve, of which 0.30% is yours; after graduation 0.50% per trade, of which about 0.32% is yours.</li>
              <li data-testid="launch-terms-threshold">
                Graduates at {selectedThreshold ? `${selectedThreshold} ZEC` : 'a threshold set automatically at launch'} in the curve; then liquidity is locked forever and you keep
                earning from every trade.
              </li>
              <li>Your token's settings are locked into its pool at launch. Nobody, zkfun included, can change them later.</li>
            </ul>
          </div>
        </aside>
      </div>

      <div data-testid="launch-oracle-section" style={{ marginTop: 22 }}>
        <OracleSummary read={oracleRead} loading={oracleLoading} onRefresh={() => warm(true)} testNote={environment.testNetwork ? (environment.testOracleNote ?? null) : null} />
      </div>

      {LaunchTools && <LaunchTools env={env} signer={signer} status={status} oracleView={oracleView} log={log} />}
    </section>
  );
}
