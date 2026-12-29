"use strict"; {
    const PAGE_SIZE = 10;
    const { h } = HFS;
    const { useState, useEffect, useRef, useMemo, useCallback } = HFS.React;

    const CACHE_ACTIVE_TAB = 'notes_activeTab';
    const CACHE_INPUT_TEXT = 'notes_inputText';
    const CACHE_ACTIVE_CATEGORY = 'notes_activeCategory';
    const CACHE_CATEGORY_ORDER = 'notes_categoryOrder';

    // ===== [修改] 側邊欄寬度快取（px 固定寬度）=====
    // 寬度以 px 記錄，瀏覽器/頁面比例再怎麼變，面板寬度都保持不變。
    const CACHE_PANEL_WIDTH = 'notes_panelWidth';   // 新：px
    const CACHE_PANEL_RATIO = 'notes_panelRatio';   // 舊：vw 百分比，只用於一次性遷移
    const DEFAULT_PANEL_WIDTH = 480;                // 預設面板寬度（px）
    const PANEL_WIDTH_MIN = 300;                    // 面板最小實際寬度（px）
    const PANEL_WIDTH_MAX_VIEWPORT = 0.55;          // 最多佔目前視窗 55%，避免小視窗被整個蓋住

    function getPanelWidthMax(vw = window.innerWidth) {
        if (!vw || vw <= 0) return Infinity;
        return Math.max(PANEL_WIDTH_MIN, Math.round(vw * PANEL_WIDTH_MAX_VIEWPORT));
    }
    function clampPanelWidth(val, vw = window.innerWidth) {
        if (!isFinite(val)) val = DEFAULT_PANEL_WIDTH;
        return Math.round(Math.max(PANEL_WIDTH_MIN, Math.min(getPanelWidthMax(vw), val)));
    }

    function loadPanelWidth() {
        try {
            const raw = localStorage.getItem(CACHE_PANEL_WIDTH);
            const v = parseFloat(raw);
            if (raw !== null && isFinite(v) && v > 0) return clampPanelWidth(v);

            // 舊版存的是 vw 百分比，依目前視窗換算成 px 後遷移，之後就固定不再跟著視窗縮放
            const oldRatio = parseFloat(localStorage.getItem(CACHE_PANEL_RATIO));
            if (isFinite(oldRatio) && oldRatio > 0) {
                const migrated = clampPanelWidth((oldRatio / 100) * window.innerWidth);
                try {
                    localStorage.setItem(CACHE_PANEL_WIDTH, String(migrated));
                    localStorage.removeItem(CACHE_PANEL_RATIO);
                } catch {}
                return migrated;
            }
        } catch {}
        return clampPanelWidth(DEFAULT_PANEL_WIDTH);
    }
    function savePanelWidth(val) {
        val = clampPanelWidth(val);
        if (!isFinite(val)) return;
        try { localStorage.setItem(CACHE_PANEL_WIDTH, String(val)); } catch {}
    }
    // 只做「不超出視窗」的顯示保護，不回寫已儲存的 px 寬度：
    // 視窗變窄時面板暫時收斂，視窗還原後寬度回到使用者設定的值。
    function applyPanelWidthToDom(val) {
        const safe = clampPanelWidth(val);
        document.body.style.setProperty('--note-panel-width', safe + 'px');
        return safe;
    }

    // ===== [新增] 面板展開狀態持久化 =====
    const CACHE_PANEL_OPEN = 'notes_panelOpen';

    function loadPanelOpen() {
        try {
            const v = localStorage.getItem(CACHE_PANEL_OPEN);
            if (v === '0') return false;
            if (v === '1') return true;
        } catch {}
        return true; // 預設展開
    }
    function savePanelOpen(open) {
        try { localStorage.setItem(CACHE_PANEL_OPEN, open ? '1' : '0'); } catch {}
    }

    // ===== [新增] 面板是否開啟（show）持久化 =====
    const CACHE_PANEL_SHOW = 'notes_panelShow';

    function loadPanelShow() {
        try {
            const v = localStorage.getItem(CACHE_PANEL_SHOW);
            if (v === '0') return false;
            if (v === '1') return true;
        } catch {}
        return false; // 預設關閉（首次進入不自動彈出）
    }
    function savePanelShow(show) {
        try { localStorage.setItem(CACHE_PANEL_SHOW, show ? '1' : '0'); } catch {}
    }
    // ===== [/新增] =====

    let isGuest = false;
    let currentSnapUser = '';
    let currentIsAdmin = false;
    let publicTabsList = [];

    async function syncSessionIdentity() {
        let session = null
        let ok = false
        try {
            if (HFS.apiCall) {
                session = await HFS.apiCall('refresh_session')
                ok = true
            }
        } catch {}
        if (!ok) return currentSnapUser
        const name = session && session.username ? String(session.username) : ''
        if (name) {
            currentSnapUser = name
            currentIsAdmin = session.isAdmin === true || name === 'admin'
            isGuest = false
        } else {
            currentSnapUser = ''
            currentIsAdmin = false
            isGuest = true
        }
        try {
            if (HFS.state) {
                HFS.state.username = name
                HFS.state.isAdmin = currentIsAdmin
            }
        } catch {}
        return name
    }

    async function checkAccess() {
        try {
            const res = await fetch('/~/api/notes/check', { cache: 'no-store' })
            const data = await res.json()
            if (data.isGuest === false) {
                isGuest = false
                await syncSessionIdentity()
            } else {
                currentSnapUser = ''
                currentIsAdmin = false
                isGuest = true
                try {
                    if (HFS.state) {
                        HFS.state.username = ''
                        HFS.state.isAdmin = false
                    }
                } catch {}
            }
            publicTabsList = data.publicTabs || [];
            return data.allowed;
        } catch { return false; }
    }

// ============================================
// 安全化工具函数
// ============================================
function safeFileName(name, maxLen = 60) {
    if (!name) return 'file';
    const lastDot = name.lastIndexOf('.');
    let baseName = lastDot > 0 ? name.slice(0, lastDot) : name;
    let ext = lastDot > 0 ? name.slice(lastDot) : '';

    baseName = baseName
        .replace(/[^\w\-.]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '');

    if (!baseName) baseName = 'file';
    if (baseName.length > maxLen) baseName = baseName.slice(0, maxLen);

    ext = ext.replace(/[^\w.]/g, '');
    if (ext.length > 10) ext = ext.slice(0, 10);

    return baseName + ext;
}

function safeDisplayName(name, maxLen = 120) {
    if (!name) return 'file';
    let s = String(name)
        .replace(/[\r\n\t]/g, ' ')
        .replace(/[\[\]]/g, '')
        .replace(/[:]/g, '_')
        .replace(/\s+/g, ' ')
        .trim();
    if (!s) s = 'file';
    if (s.length > maxLen) s = s.slice(0, maxLen) + '…';
    return s;
}

// ============================================
// 字数统计：中文单字计 1，英文单词计 1，链接不计入
// ============================================
function countWords(text) {
    if (!text) return 0;
    let s = String(text).replace(/https?:\/\/[^\s<>"'\)\]]+/gi, ' ');
    const cjkRegex = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g;
    const wordRegex = /[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*/g;
    const cjkCount = (s.match(cjkRegex) || []).length;
    const wordCount = (s.match(wordRegex) || []).length;
    return cjkCount + wordCount;
}

// ============================================
// 工具：把 ISO 时间戳转成 datetime-local 的 value
// ============================================
function toLocalDatetimeValue(isoTs) {
    const d = new Date(isoTs);
    if (isNaN(d.getTime())) return '';
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// ============================================
// 上傳：分塊上傳（JSON + base64，每塊 1MB）
// 避免單次 body 過大被 HFS 核心層中斷
// ============================================
const NOTES_PLUGIN_CONFIG = (() => {
    try { return HFS.getPluginConfig() || {}; } catch { return {}; }
})();
const UPLOAD_CHUNK_MB = Math.min(32, Math.max(1, Number(NOTES_PLUGIN_CONFIG.uploadChunkSizeMB) || 4));
const UPLOAD_CHUNK_SIZE = UPLOAD_CHUNK_MB * 1024 * 1024;

function getUploadLimitMB(mimeType) {
    const media = /^(image|video|audio)\//i.test(String(mimeType || ''));
    const configured = Number(media ? NOTES_PLUGIN_CONFIG.maxMediaSizeMB : NOTES_PLUGIN_CONFIG.maxFileSizeMB);
    return Math.max(1, isFinite(configured) && configured > 0 ? configured : (media ? 1024 : 2048));
}

async function uploadFile(file) {
    const rawName = file.name;
    const safeName = safeFileName(rawName);
    const displayName = safeDisplayName(rawName);

    const limitMB = getUploadLimitMB(file.type);
    if (file.size > limitMB * 1024 * 1024) {
        throw new Error(`File too large: ${(file.size / 1024 / 1024).toFixed(1)} MB (max ${limitMB} MB)`);
    }

    const uploadId = `up_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const totalChunks = Math.max(1, Math.ceil(file.size / UPLOAD_CHUNK_SIZE));

    for (let i = 0; i < totalChunks; i++) {
        const start = i * UPLOAD_CHUNK_SIZE;
        const end = Math.min(start + UPLOAD_CHUNK_SIZE, file.size);
        const chunkBlob = file.slice(start, end);

        const base64 = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
                const result = reader.result;
                const idx = result.indexOf(',');
                resolve(idx >= 0 ? result.slice(idx + 1) : result);
            };
            reader.onerror = () => reject(new Error('Failed to read file chunk'));
            reader.readAsDataURL(chunkBlob);
        });

        const res = await fetch('/~/api/notes/upload-chunk', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                uploadId,
                index: i,
                totalChunks,
                name: safeName,
                displayName,
                originalName: rawName,
                mimeType: file.type || 'application/octet-stream',
                data: base64
            })
        });

        if (!res.ok) {
            let msg = `Upload failed at chunk ${i + 1}/${totalChunks} (status: ${res.status})`;
            try {
                const err = await res.json();
                if (err && err.error) msg = err.error;
            } catch {}
            if (res.status === 413) {
                msg = 'File too large for server (413). Try a smaller file or reduce chunk size.';
            }
            throw new Error(msg);
        }
    }

    const finalRes = await fetch('/~/api/notes/upload-finalize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            uploadId,
            totalChunks,
            name: safeName,
            displayName,
            originalName: rawName,
            mimeType: file.type || 'application/octet-stream'
        })
    });

    if (!finalRes.ok) {
        let msg = 'Upload finalize failed (status: ' + finalRes.status + ')';
        try {
            const err = await finalRes.json();
            if (err && err.error) msg = err.error;
        } catch {}
        throw new Error(msg);
    }

    const data = await finalRes.json();
    return { ...data, displayName };
}

    function createFilePicker(accept = '*') {
        return new Promise((resolve, reject) => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = accept;
            input.multiple = true;
            input.onchange = async () => {
                const files = Array.from(input.files);
                if (files.length === 0) { reject(new Error('No file selected')); return; }
                for (const f of files) {
                    if (f.size > 200 * 1024 * 1024) {
                        HFS.toast(`File "${f.name}" too large (max 200MB)`, 'error');
                        reject(new Error('File too large'));
                        return;
                    }
                }
                resolve(files);
            };
            input.click();
        });
    }

    function getVideoThumbPath(tab, fileId, thumbFormat) {
        const ext = fileId.split('.').pop();
        const videoExts = ['mp4', 'webm', 'ogg', 'mov', 'avi', 'mkv', 'wmv', 'flv'];
        if (videoExts.includes(ext.toLowerCase())) {
            const baseName = fileId.substring(0, fileId.lastIndexOf('.'));
            const safeTab = encodeURIComponent(tab);
            const safeBase = encodeURIComponent(baseName);
            const jpgPath = `/~/notes/thumb/${safeTab}/${safeBase}.jpg`;
            const gifPath = `/~/notes/thumb/${safeTab}/${safeBase}.gif`;
            return {
                jpg: jpgPath,
                gif: gifPath,
                primary: thumbFormat === 'gif' ? gifPath : jpgPath,
                fallback: thumbFormat === 'gif' ? jpgPath : gifPath
            };
        }
        return null;
    }

    let globalEditingNoteTs = null;
    let globalEditingTab = null;
    let globalEditTextareaRef = null;
    let globalEditValue = '';
    let globalSetEditValue = null;
    let globalActiveTab = '';

    function AdaptiveThumbImage(props) {
        const { src, alt, className, loading } = props;
        const thumbSrc = src + '?get=thumb';
        const isGif = /\.gif(\?.*)?$/i.test(src);
        const [currentSrc, setCurrentSrc] = useState(isGif ? src : thumbSrc);
        const [useThumb, setUseThumb] = useState(!isGif);
        const [thumbFailed, setThumbFailed] = useState(isGif);

        const handleError = useCallback(() => {
            if (useThumb && !thumbFailed) {
                setThumbFailed(true);
                setCurrentSrc(src);
                setUseThumb(false);
            }
        }, [useThumb, thumbFailed, src]);

        const handleClick = useCallback((e) => {
            e.stopPropagation();
            if (isGif) return;
            if (thumbFailed) return;
            if (useThumb) {
                setUseThumb(false);
                setCurrentSrc(src);
                HFS.toast('Switched to original image', 'info');
            } else {
                setUseThumb(true);
                setCurrentSrc(thumbSrc);
                HFS.toast('Switched to thumbnail', 'info');
            }
        }, [useThumb, thumbFailed, isGif, src, thumbSrc]);

        const handleLoad = useCallback((e) => {
            e.currentTarget.style.opacity = '1';
        }, []);

        return h('img', {
            src: currentSrc,
            alt: alt,
            className: className,
            loading: loading,
            onClick: handleClick,
            onError: handleError,
            onLoad: handleLoad,
            'data-original-src': src,
            'data-thumb-src': thumbSrc,
            'data-use-thumb': useThumb ? 'true' : 'false',
            'data-is-gif': isGif ? 'true' : 'false'
        });
    }

    // ========== NoteItem 组件 ==========
    function NoteItem({ note, onDelete, onEdit, onToggleStar, onToggleCollapse, searchTerm, activeMatches, noteRef, activeTab, fontSize, thumbMap, attNames, isFullscreenColumn, tabName, thumbFormat, isVisible = false, onEditingChange, isEditingThis, onPaste, onRenameTs, collapseSignal }) {
        const { u, ts, starred, collapsed } = note;
        const isPending = note._pending === true;
        const summaryText = note.s || (note.m ? note.m.substring(0, 200) : '');
        const hasMoreContent = note.hasMore !== undefined ? note.hasMore : (note.m ? note.m.length > 200 : false);
        const initialFullContent = note.m || null;

        const { username, isAdmin } = HFS.useSnapState();
        const [editing, setEditing] = useState(false);
        const [editVal, setEditVal] = useState('');
        const inputRef = useRef(null);
        const textareaRef = useRef(null);
        const noteItemRef = useRef(null);
        const preEditScrollRef = useRef(null);
        const videoRef = useRef(null);
        const [videoPlaying, setVideoPlaying] = useState(false);
        const [localCollapsed, setLocalCollapsed] = useState(null);
        const [imageViewMode, setImageViewMode] = useState({});
        const [fullContent, setFullContent] = useState(initialFullContent);
        const [loadingFull, setLoadingFull] = useState(false);
        const [isContentFullyLoaded, setIsContentFullyLoaded] = useState(initialFullContent !== null);

        const [editingTs, setEditingTs] = useState(false);
        const [savingTs, setSavingTs] = useState(false);
        const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
        const tsInputRef = useRef(null);
        const discardCancelRef = useRef(null);

        const lastTapRef = useRef(0);
        const tapTimerRef = useRef(null);

        const isAdminUser = isAdmin === true || username === 'admin';
        const isOwner = username && (isAdminUser || username === u);
        const currentGuest = isGuest;
        const effectiveTab = tabName || activeTab;
        const effectiveCollapsed = localCollapsed !== null ? localCollapsed : (collapsed || false);

        const canGuestDownload = currentGuest &&
            Array.isArray(publicTabsList) &&
            publicTabsList.includes(effectiveTab);

        useEffect(() => {
            if (isEditingThis && !editing) {
                loadFullContentForEdit();
            } else if (!isEditingThis && editing) {
                setEditing(false);
                setEditingTs(false);
                globalEditingNoteTs = null;
                globalEditingTab = null;
                globalEditTextareaRef = null;
                globalEditValue = '';
                globalSetEditValue = null;
                globalActiveTab = '';
            }
        }, [isEditingThis]);

        useEffect(() => {
            if (onEditingChange) {
                onEditingChange(editing ? ts : null);
            }
        }, [editing, ts, onEditingChange]);

        useEffect(() => {
            setEditing(false);
            setLocalCollapsed(null);
            setImageViewMode({});
            setVideoPlaying(false);
            setFullContent(initialFullContent);
            setLoadingFull(false);
            setIsContentFullyLoaded(initialFullContent !== null);
            setEditingTs(false);
            setSavingTs(false);
            if (videoRef.current) {
                videoRef.current.pause();
                videoRef.current.style.display = 'none';
            }
            if (globalEditingNoteTs === ts && globalEditingTab === effectiveTab) {
                globalEditingNoteTs = null;
                globalEditingTab = null;
                globalEditTextareaRef = null;
                globalEditValue = '';
                globalSetEditValue = null;
                globalActiveTab = '';
            }
        }, [activeTab, ts, effectiveTab]);

        // 伺服器端的「全部收起」等操作更新 collapsed 時，清掉本地的暫時狀態
        useEffect(() => {
            setLocalCollapsed(null);
        }, [collapsed, collapseSignal]);

        useEffect(() => {
            if (!showDiscardConfirm) return;
            const timer = setTimeout(() => discardCancelRef.current?.focus(), 0);
            const onKeyDown = (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setShowDiscardConfirm(false);
                    setTimeout(() => textareaRef.current?.focus(), 0);
                }
            };
            document.addEventListener('keydown', onKeyDown, true);
            return () => {
                clearTimeout(timer);
                document.removeEventListener('keydown', onKeyDown, true);
            };
        }, [showDiscardConfirm]);

        useEffect(() => {
            if (editing && textareaRef.current) {
                textareaRef.current.style.height = 'auto';
                textareaRef.current.style.height = textareaRef.current.scrollHeight + 'px';
            }
        }, [editVal, editing]);

        useEffect(() => {
            if (editing) {
                globalEditingNoteTs = ts;
                globalEditingTab = effectiveTab;
                globalEditTextareaRef = textareaRef;
                globalEditValue = editVal;
                globalSetEditValue = setEditVal;
                globalActiveTab = effectiveTab;
            } else {
                if (globalEditingNoteTs === ts && globalEditingTab === effectiveTab) {
                    globalEditingNoteTs = null;
                    globalEditingTab = null;
                    globalEditTextareaRef = null;
                    globalEditValue = '';
                    globalSetEditValue = null;
                    globalActiveTab = '';
                }
            }
            return () => {
                if (globalEditingNoteTs === ts && globalEditingTab === effectiveTab) {
                    globalEditingNoteTs = null;
                    globalEditingTab = null;
                    globalEditTextareaRef = null;
                    globalEditValue = '';
                    globalSetEditValue = null;
                    globalActiveTab = '';
                }
            };
        }, [editing, ts, effectiveTab, editVal]);

        useEffect(() => {
            if (editingTs && tsInputRef.current) {
                tsInputRef.current.focus();
                try { tsInputRef.current.showPicker?.(); } catch {}
            }
        }, [editingTs]);

        useEffect(() => {
            return () => {
                if (tapTimerRef.current) {
                    clearTimeout(tapTimerRef.current);
                    tapTimerRef.current = null;
                }
            };
        }, []);

        const mediaThumbPaths = useMemo(() => {
            const paths = {};
            if (!thumbMap) return paths;
            const text = fullContent || summaryText || '';
            const unifiedRegex = /\[(mov):([^\]]+)\]/g;
            let match;
            while ((match = unifiedRegex.exec(text)) !== null) {
                const payload = match[2];
                const ci = payload.indexOf(':');
                const fid = ci > -1 ? payload.substring(0, ci) : payload;
                if (thumbMap[fid]) {
                    paths[fid] = getVideoThumbPath(effectiveTab, fid, thumbFormat);
                }
            }
            return paths;
        }, [thumbMap, fullContent, summaryText, effectiveTab, thumbFormat]);

        const loadFullContentForEdit = useCallback(async () => {
            if (isPending) return;
            if (!preEditScrollRef.current) {
                const scrollEl = noteItemRef.current?.closest('.note-items');
                if (scrollEl) {
                    preEditScrollRef.current = { el: scrollEl, top: scrollEl.scrollTop };
                }
            }
            let content = fullContent;
            if (content === null) {
                setLoadingFull(true);
                try {
                    const res = await fetch(`/~/api/notes/get-full?ts=${encodeURIComponent(ts)}&tab=${encodeURIComponent(effectiveTab)}`);
                    if (res.ok) {
                        const data = await res.json();
                        content = data.m || summaryText;
                        setFullContent(content);
                        setIsContentFullyLoaded(true);
                    } else {
                        content = summaryText;
                        setFullContent(summaryText);
                        setIsContentFullyLoaded(true);
                    }
                } catch (e) {
                    content = summaryText;
                    setFullContent(summaryText);
                    setIsContentFullyLoaded(true);
                } finally {
                    setLoadingFull(false);
                }
            } else {
                setIsContentFullyLoaded(true);
            }

            if (effectiveCollapsed) {
                if (currentGuest || isFullscreenColumn) {
                    setLocalCollapsed(false);
                } else {
                    onToggleCollapse(ts);
                }
            }

            setTimeout(() => {
                setEditing(true);
                const editContent = content || '';
                setEditVal(editContent);
                globalEditingNoteTs = ts;
                globalEditingTab = effectiveTab;
                globalEditValue = editContent;
                globalSetEditValue = setEditVal;
                globalActiveTab = effectiveTab;
                setTimeout(() => {
                    inputRef.current?.focus();
                    if (textareaRef.current) {
                        globalEditTextareaRef = textareaRef;
                        textareaRef.current.style.height = 'auto';
                        textareaRef.current.style.height = textareaRef.current.scrollHeight + 'px';
                    }
                }, 50);
            }, effectiveCollapsed ? 150 : 50);
        }, [ts, effectiveTab, fullContent, summaryText, effectiveCollapsed, currentGuest, isFullscreenColumn, onToggleCollapse, isPending]);

        const loadFullContent = useCallback(async () => {
            if (fullContent !== null || loadingFull || !hasMoreContent || isPending) return;
            setLoadingFull(true);
            try {
                const res = await fetch(`/~/api/notes/get-full?ts=${encodeURIComponent(ts)}&tab=${encodeURIComponent(effectiveTab)}`);
                if (res.ok) {
                    const data = await res.json();
                    setFullContent(data.m || summaryText);
                    setIsContentFullyLoaded(true);
                } else {
                    setFullContent(summaryText);
                    setIsContentFullyLoaded(true);
                }
            } catch (e) {
                setFullContent(summaryText);
                setIsContentFullyLoaded(true);
            } finally {
                setLoadingFull(false);
            }
        }, [fullContent, loadingFull, hasMoreContent, ts, effectiveTab, summaryText, isPending]);

        useEffect(() => {
            if (!effectiveCollapsed && fullContent === null && hasMoreContent && !isPending) {
                loadFullContent();
            }
        }, [effectiveCollapsed, fullContent, hasMoreContent, loadFullContent, isPending]);

        const handleDblClick = async (e) => {
            if (isPending) return;
            if (isFullscreenColumn) return;

            if (e && e.target) {
                const target = e.target;
                if (target.closest('video, audio, source, .note-mov-wrapper, .note-mov-player, .note-audio-wrapper, .note-audio-player')) {
                    return;
                }
            }

            if (isOwner && !currentGuest) {
                if (globalEditingNoteTs && globalEditingNoteTs !== ts) {
                }
                if (!preEditScrollRef.current) {
                    const scrollEl = noteItemRef.current?.closest('.note-items');
                    if (scrollEl) {
                        preEditScrollRef.current = { el: scrollEl, top: scrollEl.scrollTop };
                    }
                }
                loadFullContentForEdit();
            }
        };

        const handleTouchEnd = useCallback((e) => {
            if (isPending) return;
            if (!('ontouchstart' in window)) return;
            if (isFullscreenColumn) return;
            if (!(isOwner && !currentGuest)) return;

            const target = e.target;
            if (target.closest('button, a, input, textarea, audio, video, source, .note-inline-img, .note-cover-image, .note-mov-wrapper, .note-mov-player, .note-audio-wrapper, .note-audio-player')) {
                return;
            }

            const now = Date.now();
            const DOUBLE_TAP_DELAY = 300;

            if (now - lastTapRef.current < DOUBLE_TAP_DELAY) {
                if (tapTimerRef.current) {
                    clearTimeout(tapTimerRef.current);
                    tapTimerRef.current = null;
                }
                lastTapRef.current = 0;
                e.preventDefault();
                loadFullContentForEdit();
            } else {
                lastTapRef.current = now;
                if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
                tapTimerRef.current = setTimeout(() => {
                    tapTimerRef.current = null;
                }, DOUBLE_TAP_DELAY);
            }
        }, [isFullscreenColumn, isOwner, currentGuest, loadFullContentForEdit, isPending]);

        const saveTs = useCallback(async () => {
            if (savingTs) return ts;
            const val = tsInputRef.current?.value;
            if (!val) { setEditingTs(false); return ts; }
            const newDate = new Date(val);
            if (isNaN(newDate.getTime())) { setEditingTs(false); return ts; }
            const newTs = newDate.toISOString();
            if (newTs === ts) { setEditingTs(false); return ts; }

            setSavingTs(true);
            let finalTs = ts;
            try {
                if (typeof onRenameTs === 'function') {
                    const result = await onRenameTs(ts, newTs);
                    if (result) finalTs = result;
                }
            } catch {}
            setSavingTs(false);
            setEditingTs(false);
            return finalTs;
        }, [ts, onRenameTs, savingTs]);

        const cancelEditTs = useCallback(() => {
            setEditingTs(false);
        }, []);

        const restoreEditScroll = () => {
            const saved = preEditScrollRef.current;
            preEditScrollRef.current = null;
            if (!saved || !saved.el) return;
            const apply = () => {
                try {
                    const el = saved.el.isConnected ? saved.el : document.querySelector('.note-items');
                    if (el) el.scrollTop = saved.top;
                } catch {}
            };
            // 編輯模式只渲染目前 note，列表高度會暫時改變；等完整列表回來後再還原
            requestAnimationFrame(() => {
                apply();
                setTimeout(apply, 120);
                setTimeout(apply, 400);
            });
        };

        const closeEditor = () => {
            setShowDiscardConfirm(false);
            setEditing(false);
            setEditingTs(false);
            globalEditingNoteTs = null;
            globalEditingTab = null;
            globalEditTextareaRef = null;
            globalEditValue = '';
            globalSetEditValue = null;
            globalActiveTab = '';
            onEditingChange?.(null);
            restoreEditScroll();
        };

        const handleSave = () => {
            const trimmed = editVal.trim();
            const doSave = async () => {
                let currentTs = ts;
                if (editingTs) {
                    currentTs = await saveTs();
                }

                closeEditor();
                if (trimmed) {
                    onEdit(currentTs, trimmed);
                    setFullContent(trimmed);
                    setIsContentFullyLoaded(true);
                }
            };
            doSave();
        };

        const handleCancel = () => {
            const original = fullContent !== null ? fullContent : summaryText;
            if (editVal !== original) {
                setShowDiscardConfirm(true);
                return;
            }
            closeEditor();
        };

        const dismissDiscardConfirm = () => {
            setShowDiscardConfirm(false);
            setTimeout(() => textareaRef.current?.focus(), 0);
        };

        const confirmDiscard = () => {
            setShowDiscardConfirm(false);
            closeEditor();
        };

        const handleCopyAll = () => {
            if (navigator.clipboard) {
                navigator.clipboard.writeText(editVal).then(() => {
                    HFS.toast('Copied to clipboard', 'success');
                }).catch(() => {
                    HFS.toast('Failed to copy', 'error');
                });
            } else {
                const ta = textareaRef.current;
                if (ta) {
                    ta.select();
                    document.execCommand('copy');
                    HFS.toast('Copied to clipboard', 'success');
                }
            }
        };

        const handleEditUpload = async () => {
            if (currentGuest) { HFS.toast('Please login to upload files', 'info'); return; }
            try {
                const files = await createFilePicker('*');
                HFS.toast(`Uploading ${files.length} file(s)...`, 'info');
                let allMarks = '';
                for (const file of files) {
                    try {
                        const result = await uploadFile(file);
                        const displayName = result.displayName || result.name || file.name;
                        if (result.isImage) {
                            allMarks += `[img:${result.fileId}]`;
                        } else if (result.isVideo) {
                            allMarks += `[mov:${result.fileId}:${displayName}]`;
                        } else if (result.isAudio) {
                            allMarks += `[mov:${result.fileId}:${displayName}]`;
                        } else {
                            allMarks += `[att:${result.fileId}:${displayName}]`;
                        }
                    } catch (e) {
                        HFS.toast(`Failed to upload "${file.name}": ${e.message || 'error'}`, 'error');
                    }
                }
                if (allMarks) {
                    const textarea = textareaRef.current;
                    if (textarea) {
                        const start = textarea.selectionStart;
                        const end = textarea.selectionEnd;
                        const newVal = editVal.slice(0, start) + allMarks + editVal.slice(end);
                        setEditVal(newVal);
                        globalEditValue = newVal;
                        setTimeout(() => {
                            textarea.focus();
                            textarea.setSelectionRange(start + allMarks.length, start + allMarks.length);
                        }, 50);
                    } else {
                        setEditVal(prev => {
                            const newV = prev + allMarks;
                            globalEditValue = newV;
                            return newV;
                        });
                    }
                    HFS.toast(`${files.length} file(s) uploaded`, 'success');
                }
            } catch (e) {
                if (e.message !== 'No file selected') {
                    HFS.toast('Failed to upload file(s)', 'error');
                }
            }
        };

        const renderContentWithHighlight = (content, isEditMode) => {
            if (!content) return '';

            const linkRegex = /(https?:\/\/\S+)/gi;
            const imgExtRegex = /\.(gif|jpe?g|tiff?|png|webp|bmp)(\?.*)?$/i;

            const text = typeof content === 'string' ? content : '';
            if (!text) return '';

            const applyHighlight = (textContent) => {
                if (!searchTerm) return textContent;
                const escaped = searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const regex = new RegExp(`(${escaped})`, 'gi');
                const parts = textContent.split(regex);
                let matchIdx = 0;
                return parts.map((part, i) => {
                    if (regex.test(part)) {
                        const idx = matchIdx++;
                        const isActive = activeMatches && activeMatches.includes(idx);
                        return h('mark', {
                            key: `hl-${i}`,
                            className: `note-highlight${isActive ? ' note-highlight-active' : ''}`,
                            ref: isActive ? noteRef : null
                        }, part);
                    }
                    return part;
                });
            };

            const parts = [];
            let lastIndex = 0;

            const allMatches = [];
            const unifiedRegex = /\[(img|mov|att):([^\]]+)\]/g;
            let match;
            while ((match = unifiedRegex.exec(text)) !== null) {
                const t = match[1];
                const payload = match[2];
                if (t === 'img') {
                    allMatches.push({ index: match.index, endIndex: match.index + match[0].length, type: 'image', imageId: payload });
                } else if (t === 'mov' || t === 'att') {
                    const ci = payload.indexOf(':');
                    const fid = ci > -1 ? payload.substring(0, ci) : payload;
                    const nm = ci > -1 ? payload.substring(ci + 1) : payload;
                    allMatches.push({ index: match.index, endIndex: match.index + match[0].length, type: t === 'mov' ? 'media' : 'attachment', fileId: fid, name: nm });
                }
            }

            lastIndex = 0;
            for (const m of allMatches) {
                if (m.index > lastIndex) {
                    parts.push({ type: 'text', content: text.slice(lastIndex, m.index) });
                }
                if (m.type === 'image') {
                    parts.push({ type: 'image', imageId: m.imageId });
                } else if (m.type === 'media') {
                    parts.push({ type: 'media', fileId: m.fileId, name: m.name });
                } else if (m.type === 'attachment') {
                    parts.push({ type: 'attachment', fileId: m.fileId, name: m.name });
                }
                lastIndex = m.endIndex;
            }

            if (lastIndex < text.length) {
                parts.push({ type: 'text', content: text.slice(lastIndex) });
            }

            return parts.map((part, i) => {
                if (part.type === 'image') {
                    const imgBase = isEditMode ? `/~/notes/temp/` : `/~/notes/img/${encodeURIComponent(effectiveTab)}/`;
                    const thumbBase = `/~/notes/thumb/${encodeURIComponent(effectiveTab)}/`;
                    const fullUrl = imgBase + encodeURIComponent(part.imageId);
                    const thumbUrl = thumbBase + encodeURIComponent(part.imageId);
                    const ext = part.imageId.split('.').pop()?.toLowerCase();
                    const isGif = ext === 'gif';

                    const hasThumb = !isGif;
                    const viewMode = imageViewMode[part.imageId] || 'thumbnail';
                    const useThumb = !isGif && !isEditMode && viewMode === 'thumbnail';
                    const initialSrc = useThumb ? thumbUrl : fullUrl;

                    return h('img', {
                        key: `img-${i}`,
                        src: initialSrc,
                        'data-full-src': fullUrl,
                        'data-thumb-src': thumbUrl,
                        'data-has-thumb': hasThumb ? 'true' : 'false',
                        'data-is-thumb': useThumb ? 'true' : 'false',
                        'data-image-id': part.imageId,
                        'data-retry-count': '0',
                        alt: isGif ? 'GIF Image' : 'Image',
                        className: 'note-inline-img',
                        loading: 'lazy',
                        onClick: function(e) {
                            const img = e.currentTarget;
                            const imageId = img.dataset.imageId;
                            if (isGif) return;
                            const isThumb = img.dataset.isThumb === 'true';
                            if (isThumb) {
                                img.src = img.dataset.fullSrc;
                                img.dataset.isThumb = 'false';
                                img.title = 'Click to view thumbnail';
                                HFS.toast('Switched to original image', 'info');
                            } else {
                                img.src = img.dataset.thumbSrc;
                                img.dataset.isThumb = 'true';
                                img.title = 'Click to view original image';
                                HFS.toast('Switched to thumbnail', 'info');
                            }
                        },
                        onLoad: function(e) {
                            const img = e.currentTarget;
                            img.style.opacity = '1';
                            img.dataset.retryCount = '0';
                        },
                        onError: function(e) {
                            const img = e.currentTarget;
                            let retryCount = parseInt(img.dataset.retryCount || '0', 10);
                            if (retryCount >= 2) {
                                img.style.opacity = '1';
                                return;
                            }
                            if (img.dataset.isThumb === 'true' && img.src !== img.dataset.fullSrc) {
                                img.dataset.retryCount = String(retryCount + 1);
                                img.src = img.dataset.fullSrc;
                                img.dataset.isThumb = 'false';
                                img.dataset.hasThumb = 'false';
                                img.title = 'Image (no thumbnail available)';
                            }
                            img.style.opacity = '1';
                        },
                        title: isGif ? 'GIF Image' : (hasThumb ? 'Click to toggle thumbnail/original' : 'Image')
                    });
                }

                if (part.type === 'media') {
                    const movUrl = `/~/notes/mov/${encodeURIComponent(effectiveTab)}/${encodeURIComponent(part.fileId)}`;
                    const ext = part.fileId.split('.').pop()?.toLowerCase();
                    const audioExts = ['mp3', 'wav', 'flac', 'aac', 'm4a', 'opus', 'ogg', 'oga'];
                    const isAudio = audioExts.includes(ext);
                    const displayName = part.name || attNames[part.fileId] || part.fileId;
                    const hasThumb = thumbMap && thumbMap[part.fileId];
                    const videoThumbPaths = hasThumb ? (mediaThumbPaths[part.fileId] || getVideoThumbPath(effectiveTab, part.fileId, thumbFormat)) : null;

                    if (isAudio) {
                        return h('div', {
                            key: `media-${i}`,
                            className: 'note-inline-audio'
                        },
                            h('div', { className: 'note-audio-wrapper' },
                                h('div', { className: 'note-audio-info' },
                                    h('span', { className: 'note-audio-icon' }, '\uD83C\uDFB5'),
                                    h('span', {
                                        className: 'note-audio-filename',
                                        title: part.fileId
                                    }, displayName)
                                ),
                                h('audio', {
                                    className: 'note-audio-player',
                                    controls: true,
                                    preload: 'metadata'
                                },
                                    h('source', { src: movUrl })
                                )
                            )
                        );
                    }

                    let videoThumbPath = null;
                    let fallbackThumbPath = null;
                    if (videoThumbPaths) {
                        videoThumbPath = videoThumbPaths.primary;
                        fallbackThumbPath = videoThumbPaths.fallback;
                    }

                    const hasValidThumb = videoThumbPath !== null;

                    return h('div', {
                        key: `media-${i}`,
                        className: 'note-inline-mov'
                    },
                        h('div', {
                            className: 'note-mov-wrapper',
                            onClick: (e) => {
                                const wrapper = e.currentTarget;
                                const thumbCover = wrapper.querySelector('.note-mov-thumb-cover');
                                const video = wrapper.querySelector('video');
                                if (thumbCover) thumbCover.style.display = 'none';
                                if (video) {
                                    video.style.display = 'block';
                                    video.play().catch(() => {});
                                }
                            }
                        },
                            h('div', { className: 'note-mov-thumb-cover' },
                                hasValidThumb ?
                                    h('img', {
                                        src: videoThumbPath,
                                        alt: displayName,
                                        className: 'note-mov-thumb-img',
                                        loading: 'lazy',
                                        'data-retry-count': '0',
                                        onLoad: function(e) {
                                            e.currentTarget.style.opacity = '1';
                                            e.currentTarget.dataset.retryCount = '0';
                                        },
                                        onError: function(e) {
                                            const img = e.currentTarget;
                                            let retryCount = parseInt(img.dataset.retryCount || '0', 10);
                                            if (retryCount >= 2) {
                                                img.style.display = 'none';
                                                const wrapper = img.closest('.note-mov-wrapper');
                                                if (wrapper) {
                                                    const placeholder = wrapper.querySelector('.note-mov-placeholder');
                                                    if (placeholder) placeholder.style.display = 'flex';
                                                }
                                                return;
                                            }
                                            if (fallbackThumbPath && img.src !== fallbackThumbPath) {
                                                img.dataset.retryCount = String(retryCount + 1);
                                                img.src = fallbackThumbPath;
                                                return;
                                            }
                                            img.style.display = 'none';
                                            const wrapper = img.closest('.note-mov-wrapper');
                                            if (wrapper) {
                                                const placeholder = wrapper.querySelector('.note-mov-placeholder');
                                                if (placeholder) placeholder.style.display = 'flex';
                                            }
                                        }
                                    }) :
                                    h('div', {
                                        className: 'note-mov-placeholder'
                                    },
                                        h('span', { className: 'note-mov-play-icon' }, '\u25B6\uFE0E'),
                                        h('span', { className: 'note-mov-placeholder-text' }, displayName)
                                    ),
                                h('div', { className: 'note-mov-thumb-overlay' },
                                    h('div', { className: 'note-mov-placeholder-bg' },
                                        h('span', { className: 'note-mov-play-icon' }, '\u25B6\uFE0E')
                                    ),
                                    h('div', { className: 'note-mov-placeholder-info' },
                                        h('span', { className: 'note-mov-placeholder-text' }, 'Click to play video')
                                    )
                                )
                            ),
                            h('video', {
                                className: 'note-mov-player',
                                style: { display: 'none' },
                                controls: true,
                                preload: 'metadata',
                                onPlay: (e) => {
                                    const wrapper = e.target.closest('.note-mov-wrapper');
                                    const thumbCover = wrapper?.querySelector('.note-mov-thumb-cover');
                                    if (thumbCover) thumbCover.style.display = 'none';
                                    e.target.style.display = 'block';
                                }
                            },
                                h('source', { src: movUrl })
                            )
                        )
                    );
                }

                if (part.type === 'attachment') {
                    let displayName = attNames[part.fileId] || part.name || part.fileId;
                    if (!attNames[part.fileId] && !part.name) {
                        const parts = part.fileId.split('_');
                        if (parts.length >= 3) {
                            displayName = parts.slice(2).join('_');
                        }
                    }

                    const handleDownload = (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (currentGuest && !canGuestDownload) {
                            HFS.toast('Please login to download files', 'info');
                            return;
                        }
                        const url = `/~/notes/att/${encodeURIComponent(effectiveTab)}/${encodeURIComponent(part.fileId)}`;
                        const iframe = document.createElement('iframe');
                        iframe.style.display = 'none';
                        iframe.src = url;
                        document.body.appendChild(iframe);
                        setTimeout(() => {
                            document.body.removeChild(iframe);
                        }, 5000);
                    };

                    return h('span', { key: `att-${i}`, className: 'note-inline-att' },
                        h('span', { className: 'note-att-icon' }, '\u2B07\uFE0E'),
                        h('a', {
                            href: '#',
                            onClick: handleDownload,
                            className: 'note-att-link',
                            title: (currentGuest && !canGuestDownload) ? 'Login to download' : `Download: ${displayName}`
                        }, displayName)
                    );
                }

                const textParts = part.content.split(linkRegex);
                return textParts.map((textPart, j) => {
                    const key = `text-${i}-${j}`;
                    if (linkRegex.test(textPart)) {
                        if (imgExtRegex.test(textPart)) {
                            const isHttpUrl = /^https?:\/\//i.test(textPart);
                            if (isHttpUrl) {
                                return h('a', {
                                    key,
                                    href: textPart,
                                    target: '_blank',
                                    rel: 'noopener noreferrer',
                                    className: 'note-inline-link'
                                }, textPart);
                            }
                            return h('img', { key, src: textPart, alt: textPart, className: 'note-inline-img', loading: 'lazy' });
                        }
                        const httpVideoExtRegex = /^https?:\/\/.+\.(mp4|webm|ogg|mov|avi|mkv|wmv|flv|ts|rmvb|rm|dat|vob)(\?.*)?$/i;
                        if (httpVideoExtRegex.test(textPart)) {
                            const videoUrl = textPart;
                            const videoNameMatch = videoUrl.match(/\/([^\/]+)\.(mp4|webm|ogg|mov|avi|mkv|wmv|flv|ts|rmvb|rm|dat|vob)(\?.*)?$/i);
                            if (videoNameMatch) {
                                const videoBaseName = videoNameMatch[1];
                                const videoDir = videoUrl.substring(0, videoUrl.lastIndexOf('/'));
                                const gifCoverUrl = `${videoDir}/cache/videothumbnail/${videoBaseName}.gif`;
                                const jpgCoverUrl = `${videoDir}/cache/videothumbnail/${videoBaseName}.jpg`;
                                const displayName = videoBaseName + '.' + videoNameMatch[2];

                                return h('div', {
                                    key: `http-video-${i}-${j}`,
                                    className: 'note-inline-mov'
                                },
                                    h('div', {
                                        className: 'note-mov-wrapper',
                                        onClick: function(e) {
                                            const wrapper = e.currentTarget;
                                            const thumbCover = wrapper.querySelector('.note-mov-thumb-cover');
                                            const placeholder = wrapper.querySelector('.note-mov-placeholder');
                                            const video = wrapper.querySelector('video');
                                            if (thumbCover) thumbCover.style.display = 'none';
                                            if (placeholder) placeholder.style.display = 'none';
                                            if (video) {
                                                video.style.display = 'block';
                                                video.play().catch(() => {});
                                            }
                                        }
                                    },
                                        h('div', { className: 'note-mov-thumb-cover' },
                                            h('img', {
                                                src: gifCoverUrl,
                                                'data-fallback-src': jpgCoverUrl,
                                                alt: displayName,
                                                className: 'note-mov-thumb-img',
                                                loading: 'lazy',
                                                'data-retry-count': '0',
                                                onLoad: function(e) {
                                                    e.currentTarget.style.opacity = '1';
                                                    e.currentTarget.dataset.retryCount = '0';
                                                },
                                                onError: function(e) {
                                                    const img = e.currentTarget;
                                                    let retryCount = parseInt(img.dataset.retryCount || '0', 10);
                                                    if (retryCount >= 2) {
                                                        img.style.display = 'none';
                                                        const wrapper = img.closest('.note-mov-wrapper');
                                                        if (wrapper) {
                                                            const placeholder = wrapper.querySelector('.note-mov-placeholder');
                                                            if (placeholder) placeholder.style.display = 'flex';
                                                        }
                                                        return;
                                                    }
                                                    const fallback = img.dataset.fallbackSrc;
                                                    if (fallback && img.src !== fallback) {
                                                        img.dataset.retryCount = String(retryCount + 1);
                                                        img.src = fallback;
                                                    } else {
                                                        img.style.display = 'none';
                                                        const wrapper = img.closest('.note-mov-wrapper');
                                                        if (wrapper) {
                                                            const placeholder = wrapper.querySelector('.note-mov-placeholder');
                                                            if (placeholder) placeholder.style.display = 'flex';
                                                        }
                                                    }
                                                }
                                            }),
                                            h('div', { className: 'note-mov-thumb-overlay' },
                                                h('div', { className: 'note-mov-placeholder-bg' },
                                                    h('span', { className: 'note-mov-play-icon' }, '\u25B6\uFE0E')
                                                ),
                                                h('div', { className: 'note-mov-placeholder-info' },
                                                    h('span', { className: 'note-mov-placeholder-text' }, 'Click to play video'),
                                                    h('span', {
                                                        className: 'note-mov-filename',
                                                        title: videoUrl
                                                    }, displayName)
                                                )
                                            )
                                        ),
                                        h('div', {
                                            className: 'note-mov-placeholder',
                                            style: { display: 'none' }
                                        },
                                            h('div', { className: 'note-mov-placeholder-bg' },
                                                h('span', { className: 'note-mov-play-icon' }, '\u25B6\uFE0E')
                                            ),
                                            h('div', { className: 'note-mov-placeholder-info' },
                                                h('span', { className: 'note-mov-placeholder-text' }, 'Click to play video'),
                                                h('span', {
                                                    className: 'note-mov-filename',
                                                    title: videoUrl
                                                }, displayName)
                                            )
                                        ),
                                        h('video', {
                                            className: 'note-mov-player',
                                            style: { display: 'none' },
                                            controls: true,
                                            preload: 'metadata',
                                            onPlay: function(e) {
                                                const wrapper = e.target.closest('.note-mov-wrapper');
                                                const placeholder = wrapper?.querySelector('.note-mov-placeholder');
                                                const thumbCover = wrapper?.querySelector('.note-mov-thumb-cover');
                                                if (placeholder) placeholder.style.display = 'none';
                                                if (thumbCover) thumbCover.style.display = 'none';
                                                e.target.style.display = 'block';
                                            },
                                            onPause: function(e) {
                                                e.target.style.display = 'block';
                                            }
                                        },
                                            h('source', { src: videoUrl })
                                        )
                                    )
                                );
                            }
                        }
                        const httpAudioExtRegex = /^https?:\/\/.+\.(mp3|wav|flac|aac|m4a|opus|ogg|oga|wma|ape|aiff|alac|dsf|dff)(\?.*)?$/i;
                        if (httpAudioExtRegex.test(textPart)) {
                            return h('div', {
                                key: `http-audio-${i}-${j}`,
                                className: 'note-inline-audio'
                            },
                                h('div', { className: 'note-audio-wrapper' },
                                    h('div', { className: 'note-audio-info' },
                                        h('span', { className: 'note-audio-icon' }, '\uD83C\uDFB5'),
                                        h('span', {
                                            className: 'note-audio-filename',
                                            title: textPart
                                        }, decodeURIComponent(textPart.split('/').pop() || textPart))
                                    ),
                                    h('audio', {
                                        className: 'note-audio-player',
                                        controls: true,
                                        preload: 'metadata',
                                        style: { width: '100%' }
                                    },
                                        h('source', { src: textPart })
                                    )
                                )
                            );
                        }
                        return h('a', { key, href: textPart, target: '_blank', rel: 'noopener noreferrer', className: 'note-inline-link' }, textPart);
                    }
                    return applyHighlight(textPart);
                });
            });
        };

        const getCoverImage = (content) => {
            if (!content) return null;

            const imgMatch = content.match(/\[img:(.+?)\]/);
            if (imgMatch) return { type: 'image', id: imgMatch[1] };

            const movMatch = content.match(/\[mov:(.+?):(.+?)\]/);
            if (movMatch) {
                const fileId = movMatch[1];
                const ext = fileId.split('.').pop()?.toLowerCase();
                const videoExts = ['mp4', 'webm', 'ogg', 'mov', 'avi', 'mkv', 'wmv', 'flv'];
                if (videoExts.includes(ext)) {
                    const baseName = fileId.substring(0, fileId.lastIndexOf('.'));
                    return { type: 'video', id: fileId, thumbPath: `${baseName}.jpg`, thumbPathGif: `${baseName}.gif` };
                }
            }

            const httpVideoRegex = /(https?:\/\/[^\s]+\.(?:mp4|webm|ogg|mov|avi|mkv|wmv|flv|ts|rmvb|rm|dat|vob)(?:\?[^\s]*)?)/gi;
            const httpVideoMatch = content.match(httpVideoRegex);
            if (httpVideoMatch) {
                const videoUrl = httpVideoMatch[0];
                const videoNameMatch = videoUrl.match(/\/([^\/]+)\.(mp4|webm|ogg|mov|avi|mkv|wmv|flv|ts|rmvb|rm|dat|vob)(\?.*)?$/i);
                if (videoNameMatch) {
                    const videoBaseName = videoNameMatch[1];
                    const videoDir = videoUrl.substring(0, videoUrl.lastIndexOf('/'));
                    const gifCoverUrl = `${videoDir}/cache/videothumbnail/${videoBaseName}.gif`;
                    const jpgCoverUrl = `${videoDir}/cache/videothumbnail/${videoBaseName}.jpg`;
                    return {
                        type: 'http_video',
                        id: videoUrl,
                        url: videoUrl,
                        thumbPath: jpgCoverUrl,
                        thumbPathGif: gifCoverUrl,
                        displayName: videoBaseName + '.' + videoNameMatch[2]
                    };
                }
            }

            return null;
        };

        const getPlainText = (content) => {
            if (!content) return '';
            return content
                .replace(/\[img:(.+?)\]/g, '')
                .replace(/\[mov:(.+?):(.+?)\]/g, '')
                .replace(/\[att:(.+?):(.+?)\]/g, '')
                .trim()
                .substring(0, 150);
        };

        const handleCollapseToggle = (e) => {
            e.stopPropagation();
            if (isPending) return;

            if (currentGuest || isFullscreenColumn) {
                setLocalCollapsed(prev => prev === null ? !effectiveCollapsed : !prev);
                return;
            }
            onToggleCollapse(ts);
        };

        const handleCoverClick = (e) => {
            e.stopPropagation();
        };

        const handleDeleteClick = () => {
            if (isPending) return;
            if (currentGuest) { HFS.toast('Please login to manage notes', 'info'); return; }
            onDelete(ts);
        };

        const handleStarClick = (e) => {
            e.stopPropagation();
            if (isPending) return;
            if (currentGuest) { HFS.toast('Please login to use this feature', 'info'); return; }
            onToggleStar(ts);
        };

        if (editing) {
            const wordCount = countWords(editVal);
            return h('div', {
                className: `note-item note-item-editing ${starred ? 'note-item-starred' : ''}`,
                ref: noteItemRef,
                'data-note-ts': ts,
                style: { fontSize: fontSize + 'px' }
            },
                h('div', { className: 'note-header-row' },
                    h('div', { className: 'note-meta' },
                        editingTs ?
                            h('span', { className: 'note-ts-edit-group' },
                                h('input', {
                                    ref: tsInputRef,
                                    type: 'datetime-local',
                                    className: 'note-ts-input',
                                    defaultValue: toLocalDatetimeValue(ts),
                                    disabled: savingTs,
                                    onKeyDown: (e) => {
                                        if (e.key === 'Enter') { e.preventDefault(); saveTs(); }
                                        if (e.key === 'Escape') { e.preventDefault(); cancelEditTs(); }
                                    }
                                }),
                                h('button', {
                                    type: 'button',
                                    className: 'note-ts-confirm-btn',
                                    title: 'Confirm',
                                    disabled: savingTs,
                                    onMouseDown: (e) => e.preventDefault(),
                                    onClick: (e) => { e.stopPropagation(); saveTs(); }
                                }, savingTs ? '…' : '✓'),
                                h('button', {
                                    type: 'button',
                                    className: 'note-ts-cancel-btn',
                                    title: 'Cancel',
                                    disabled: savingTs,
                                    onMouseDown: (e) => e.preventDefault(),
                                    onClick: (e) => { e.stopPropagation(); cancelEditTs(); }
                                }, '✕')
                            ) :
                            h('span', {
                                className: 'note-ts note-ts-editable',
                                title: 'Click to edit timestamp',
                                onClick: () => setEditingTs(true)
                            }, new Date(ts).toLocaleString()),
                        h('span', { className: 'note-author' }, ' - ' + (u || 'Guest')),
                        h('span', { className: 'note-word-count' }, ` (${wordCount} 字)`)
                    ),
                    h('div', { className: 'note-edit-actions' },
                        !currentGuest && h('button', {
                            className: 'note-img-upload-btn',
                            onClick: handleEditUpload,
                            title: 'Upload files (multi-select supported)'
                        }, '\u24CA'),
                        h('button', {
                            className: 'note-copy-btn',
                            onClick: handleCopyAll,
                            title: 'Copy all content'
                        }, '\u24B8'),
                        h('button', { className: 'note-save-btn', onClick: handleSave }, '\u2713'),
                        h('button', { className: 'note-cancel-btn', onClick: handleCancel }, '\u2715')
                    )
                ),
                h('textarea', {
                    ref: (el) => {
                        inputRef.current = el;
                        textareaRef.current = el;
                        if (el) {
                            globalEditTextareaRef = { current: el };
                        }
                    },
                    value: editVal,
                    onChange(e) {
                        setEditVal(e.target.value);
                        globalEditValue = e.target.value;
                    },
                    onPaste: onPaste,
                    onKeyDown(e) {
                        if (e.key === 'Enter' && e.shiftKey) {
                            e.preventDefault();
                            handleSave();
                        }
                        if (e.key === 'Escape') {
                            handleCancel();
                        }
                    },
                    className: 'note-edit-input'
                }),
                showDiscardConfirm && (() => {
                    const dialog = h('div', {
                        className: 'note-confirm-overlay',
                        onClick: dismissDiscardConfirm
                    },
                        h('div', {
                            className: 'note-confirm-dialog',
                            role: 'dialog',
                            'aria-modal': 'true',
                            'aria-labelledby': 'note-discard-title',
                            onClick: (e) => e.stopPropagation()
                        },
                            h('h3', { id: 'note-discard-title', className: 'note-confirm-title' }, 'Close without saving?'),
                            h('p', { className: 'note-confirm-text' }, 'Your edits will be discarded.'),
                            h('div', { className: 'note-confirm-actions' },
                                h('button', {
                                    ref: discardCancelRef,
                                    type: 'button',
                                    className: 'note-confirm-cancel',
                                    onClick: dismissDiscardConfirm
                                }, 'Cancel'),
                                h('button', {
                                    type: 'button',
                                    className: 'note-confirm-discard',
                                    onClick: confirmDiscard
                                }, 'Close without saving')
                            )
                        )
                    );
                    return HFS.ReactDOM && HFS.ReactDOM.createPortal
                        ? HFS.ReactDOM.createPortal(dialog, document.body)
                        : dialog;
                })()
            );
        }

        const isCollapsed = searchTerm ? false : effectiveCollapsed;
        const displayContent = fullContent || summaryText;
        const noteLength = displayContent ? displayContent.length : 0;
        const lineCount = displayContent ? displayContent.split('\n').length : 0;
        const showFooter = !isFullscreenColumn && !isCollapsed && lineCount > 10;
        const coverData = getCoverImage(displayContent);
        const coverType = coverData?.type || null;
        const plainText = getPlainText(displayContent);

        const hasCover = coverData !== null;
        const coverImageId = coverData?.id || null;

        let coverSrc = '';
        let coverExt = '';
        let coverIsGif = false;
        let coverHasThumb = false;

        if (coverType === 'image') {
            coverExt = coverImageId.split('.').pop()?.toLowerCase();
            coverIsGif = coverExt === 'gif';
            coverHasThumb = !coverIsGif && thumbMap && thumbMap[coverImageId];
            coverSrc = coverHasThumb ?
                `/~/notes/thumb/${encodeURIComponent(effectiveTab)}/${encodeURIComponent(coverImageId)}` :
                `/~/notes/img/${encodeURIComponent(effectiveTab)}/${encodeURIComponent(coverImageId)}`;
        } else if (coverType === 'video') {
            const gifPath = `/~/notes/thumb/${encodeURIComponent(effectiveTab)}/${encodeURIComponent(coverData.thumbPathGif)}`;
            const jpgPath = `/~/notes/thumb/${encodeURIComponent(effectiveTab)}/${encodeURIComponent(coverData.thumbPath)}`;
            if (thumbFormat === 'gif') {
                coverSrc = gifPath;
                coverIsGif = true;
            } else {
                coverSrc = jpgPath;
                coverIsGif = false;
            }
            coverHasThumb = true;
        }

        const canManage = isAdminUser || isOwner;

        return h('div', {
            className: `note-item ${starred ? 'note-item-starred' : ''} ${isCollapsed && coverImageId ? 'note-item-has-cover' : ''} ${isFullscreenColumn ? 'note-item-compact' : ''} ${(isVisible || isPending) ? 'note-item-visible' : ''} ${isPending ? 'note-item-pending' : ''}`,
            onDblClick: handleDblClick,
            onTouchEnd: handleTouchEnd,
            ref: noteItemRef,
            'data-note-ts': ts,
            'data-pending': isPending ? 'true' : undefined,
            style: { fontSize: fontSize + 'px' }
        },
            h('div', { className: 'note-header-row' },
                h('div', { className: 'note-meta' },
                    h('span', { className: 'note-ts' }, isPending ? new Date().toLocaleString() : new Date(ts).toLocaleString()),
                    h('span', { className: 'note-author' }, ' - ' + (u || 'Guest')),
                    !currentGuest && !isPending && h('button', {
                        className: `note-star-btn-inline ${starred ? 'note-starred' : ''}`,
                        onClick: handleStarClick,
                        title: starred ? 'Unstar' : 'Star'
                    }, '\u2605')
                ),
                h('div', { className: 'note-header-actions' },
                    h('button', {
                        className: 'note-collapse-btn',
                        onClick: handleCollapseToggle,
                        title: isCollapsed ? 'Expand note' : 'Collapse note'
                    }, isCollapsed ? '\u25B6\uFE0E' : '\u25BC\uFE0E'),
                    canManage && !isPending && h('button', {
                        className: 'note-delete-btn',
                        onClick: handleDeleteClick,
                        title: 'Delete note'
                    }, '\u00D7')
                )
            ),
            isCollapsed && hasCover ? (() => {
                if (coverType === 'video') {
                    const gifThumbSrc = `/~/notes/thumb/${encodeURIComponent(effectiveTab)}/${encodeURIComponent(coverData.thumbPathGif)}`;
                    const jpgThumbSrc = `/~/notes/thumb/${encodeURIComponent(effectiveTab)}/${encodeURIComponent(coverData.thumbPath)}`;
                    const primarySrc = thumbFormat === 'gif' ? gifThumbSrc : jpgThumbSrc;
                    const fallbackSrc = thumbFormat === 'gif' ? jpgThumbSrc : gifThumbSrc;

                    return h('div', {
                        className: 'note-cover-wrapper',
                        onClick: handleCoverClick
                    },
                        h('div', { className: 'note-cover-image-container' },
                            h('img', {
                                src: primarySrc,
                                'data-fallback-src': fallbackSrc,
                                alt: 'Cover',
                                className: 'note-cover-image',
                                loading: 'lazy',
                                'data-retry-count': '0',
                                onError: function(e) {
                                    const img = e.currentTarget;
                                    let retryCount = parseInt(img.dataset.retryCount || '0', 10);
                                    if (retryCount >= 2) return;
                                    const fallback = img.dataset.fallbackSrc;
                                    if (fallback && img.src !== fallback) {
                                        img.dataset.retryCount = String(retryCount + 1);
                                        img.src = fallback;
                                        return;
                                    }
                                    if (!img.dataset.retried) {
                                        img.dataset.retried = '1';
                                        img.dataset.retryCount = String(retryCount + 1);
                                        img.src = img.src.replace(/[?&]t=\d+/, '') + '?t=' + Date.now();
                                        return;
                                    }
                                },
                                onLoad: function(e) {
                                    e.currentTarget.style.opacity = '1';
                                    e.currentTarget.dataset.retryCount = '0';
                                },
                                title: 'Video Cover'
                            }),
                            h('div', { className: 'note-cover-overlay' }),
                            plainText ? h('div', { className: 'note-cover-text' }, plainText) : null
                        )
                    );
                } else if (coverType === 'http_video') {
                    const gifThumbSrc = coverData.thumbPathGif;
                    const jpgThumbSrc = coverData.thumbPath;
                    const primarySrc = thumbFormat === 'gif' ? gifThumbSrc : jpgThumbSrc;
                    const fallbackSrc = thumbFormat === 'gif' ? jpgThumbSrc : gifThumbSrc;
                    const displayName = coverData.displayName || 'Video';

                    return h('div', {
                        className: 'note-cover-wrapper',
                        onClick: handleCoverClick
                    },
                        h('div', { className: 'note-cover-image-container' },
                            h('img', {
                                src: primarySrc,
                                'data-fallback-src': fallbackSrc,
                                alt: displayName,
                                className: 'note-cover-image',
                                loading: 'lazy',
                                'data-retry-count': '0',
                                onError: function(e) {
                                    const img = e.currentTarget;
                                    let retryCount = parseInt(img.dataset.retryCount || '0', 10);
                                    if (retryCount >= 2) {
                                        const container = img.closest('.note-cover-image-container');
                                        if (container) {
                                            const overlay = container.querySelector('.note-cover-overlay');
                                            if (overlay) {
                                                overlay.innerHTML = '\uD83C\uDFAC ' + displayName;
                                                overlay.style.display = 'flex';
                                                overlay.style.alignItems = 'center';
                                                overlay.style.justifyContent = 'center';
                                                overlay.style.fontSize = '14px';
                                                overlay.style.color = '#fff';
                                                overlay.style.background = 'rgba(0,0,0,0.6)';
                                            }
                                        }
                                        return;
                                    }
                                    const fallback = img.dataset.fallbackSrc;
                                    if (fallback && img.src !== fallback) {
                                        img.dataset.retryCount = String(retryCount + 1);
                                        img.src = fallback;
                                        return;
                                    }
                                    if (!img.dataset.retried) {
                                        img.dataset.retried = '1';
                                        img.dataset.retryCount = String(retryCount + 1);
                                        img.src = img.src.replace(/[?&]t=\d+/, '') + '?t=' + Date.now();
                                        return;
                                    }
                                    const container = img.closest('.note-cover-image-container');
                                    if (container) {
                                        const overlay = container.querySelector('.note-cover-overlay');
                                        if (overlay) {
                                            overlay.innerHTML = '\uD83C\uDFAC ' + displayName;
                                            overlay.style.display = 'flex';
                                            overlay.style.alignItems = 'center';
                                            overlay.style.justifyContent = 'center';
                                            overlay.style.fontSize = '14px';
                                            overlay.style.color = '#fff';
                                            overlay.style.background = 'rgba(0,0,0,0.6)';
                                        }
                                    }
                                },
                                onLoad: function(e) {
                                    e.currentTarget.style.opacity = '1';
                                    e.currentTarget.dataset.retryCount = '0';
                                },
                                title: 'Video Cover: ' + displayName
                            }),
                            h('div', { className: 'note-cover-overlay' }),
                            plainText ? h('div', { className: 'note-cover-text' }, plainText) : null
                        )
                    );
                } else {
                    return h('div', {
                        className: 'note-cover-wrapper',
                        onClick: handleCoverClick
                    },
                        h('div', { className: 'note-cover-image-container' },
                            h('img', {
                                src: coverSrc,
                                'data-full-src': `/~/notes/img/${encodeURIComponent(effectiveTab)}/${encodeURIComponent(coverImageId)}`,
                                'data-thumb-src': `/~/notes/thumb/${encodeURIComponent(effectiveTab)}/${encodeURIComponent(coverImageId)}`,
                                'data-has-thumb': coverHasThumb ? 'true' : 'false',
                                'data-is-gif': coverIsGif ? 'true' : 'false',
                                'data-image-id': coverImageId,
                                'data-retry-count': '0',
                                alt: 'Cover',
                                className: 'note-cover-image',
                                loading: 'lazy',
                                onError: function(e) {
                                    const img = e.currentTarget;
                                    let retryCount = parseInt(img.dataset.retryCount || '0', 10);
                                    if (retryCount >= 2) return;
                                    if (img.dataset.isGif === 'true') {
                                        const jpgSrc = `/~/notes/thumb/${encodeURIComponent(effectiveTab)}/${encodeURIComponent(coverImageId.replace(/\.[^.]+$/, '.jpg'))}`;
                                        img.dataset.retryCount = String(retryCount + 1);
                                        img.src = jpgSrc;
                                        img.dataset.isGif = 'false';
                                    }
                                },
                                onLoad: function(e) {
                                    e.currentTarget.style.opacity = '1';
                                    e.currentTarget.dataset.retryCount = '0';
                                },
                                title: coverIsGif ? 'GIF Image' : 'Cover Image'
                            }),
                            h('div', { className: 'note-cover-overlay' }),
                            plainText ? h('div', { className: 'note-cover-text' }, plainText) : null
                        )
                    );
                }
            })() :
                h('div', { className: `note-text ${isCollapsed ? 'note-text-collapsed' : ''}` },
                    isCollapsed ?
                        getPlainText(summaryText) :
                        loadingFull ?
                            h('span', { style: { opacity: 0.5, fontStyle: 'italic' } }, 'Loading...') :
                            renderContentWithHighlight(displayContent, false)
                ),
            isCollapsed && !coverImageId && h('div', { className: 'note-collapsed-indicator' }, '\u2026'),
            showFooter && h('div', { className: 'note-footer-bar' },
                h('div', { className: 'note-footer-info' },
                    h('span', { className: 'note-footer-ts' }, new Date(ts).toLocaleString()),
                    h('span', { className: 'note-footer-length' }, `${noteLength} chars, ${lineCount} lines`)
                ),
                h('div', { className: 'note-footer-actions' },
                    h('button', {
                        className: 'note-footer-collapse-btn',
                        onClick: handleCollapseToggle,
                        title: 'Collapse note'
                    }, '\u25B2'),
                    canManage && !isPending && h('button', {
                        className: 'note-footer-delete-btn',
                        onClick: handleDeleteClick,
                        title: 'Delete note'
                    }, '\u00D7')
                )
            )
        );
    }


    // ========== NotePanel 组件 ==========
    function NotePanel({ onClose }) {
        const CACHE_TTL = 5 * 60 * 1000;

        const getCachedInput = () => {
            try {
                return localStorage.getItem(CACHE_INPUT_TEXT) || '';
            } catch { return ''; }
        };
        const [m, sm] = useState(getCachedInput);
        const [tabs, setTabs] = useState([]);
        const [activeTab, setActiveTab] = useState(() => {
            try {
                return localStorage.getItem(CACHE_ACTIVE_TAB) || '';
            } catch { return ''; }
        });
        const [activeCategory, setActiveCategory] = useState(() => {
            try {
                return localStorage.getItem(CACHE_ACTIVE_CATEGORY) || '';
            } catch { return ''; }
        });
        const [notes, setNotes] = useState([]);
        const notesRef = useRef([]);
        const [collapseSignal, setCollapseSignal] = useState(0);
        useEffect(() => { notesRef.current = notes; }, [notes]);
        const [tabCounts, setTabCounts] = useState({});
        const [isMobile, setIsMobile] = useState(false);
        const [storageWarning, setStorageWarning] = useState(false);
        const [searchTerm, setSearchTerm] = useState('');
        const [showSearch, setShowSearch] = useState(false);
        const [currentMatch, setCurrentMatch] = useState(0);
        const [fontSize, setFontSize] = useState(() => {
            try {
                return parseInt(localStorage.getItem('notes_fontSize')) || 14;
            } catch { return 14; }
        });
        const [tabNames, setTabNames] = useState({});
        const [categories, setCategories] = useState({});
        const [categoryNames, setCategoryNames] = useState({});
        const [categoryOrder, setCategoryOrder] = useState(() => {
            try {
                return JSON.parse(localStorage.getItem(CACHE_CATEGORY_ORDER)) || [];
            } catch { return []; }
        });
        const [categoryTabOrders, setCategoryTabOrders] = useState({});
        const [renamingTab, setRenamingTab] = useState(null);
        const [renameValue, setRenameValue] = useState('');
        const [renamingCategory, setRenamingCategory] = useState(null);
        const [renameCategoryValue, setRenameCategoryValue] = useState('');
        const renameInputRef = useRef(null);
        const categoryRenameInputRef = useRef(null);
        const [starFilterActive, setStarFilterActive] = useState(false);
        const [fullscreenStarFilter, setFullscreenStarFilter] = useState(false);
        const [isDragging, setIsDragging] = useState(false);
        const [thumbMap, setThumbMap] = useState({});
        const [attNames, setAttNames] = useState({});
        const [hasMore, setHasMore] = useState(false);
        const [loadingMore, setLoadingMore] = useState(false);
        const [currentOffset, setCurrentOffset] = useState(0);
        const [showSortButtons, setShowSortButtons] = useState(false);
        const [showCategorySort, setShowCategorySort] = useState(false);
        const [isFullscreen, setIsFullscreen] = useState(false);
        const [otherTabData, setOtherTabData] = useState({});
        const [fullscreenLoadState, setFullscreenLoadState] = useState({});
        const [tabClickCount, setTabClickCount] = useState({});
        const [thumbFormat, setThumbFormat] = useState('jpg');
        const [searchResults, setSearchResults] = useState([]);
        const [isSearchingAll, setIsSearchingAll] = useState(false);
        const [searchLoadedAll, setSearchLoadedAll] = useState(false);
        const [searchProgress, setSearchProgress] = useState(0);
        const [visibleItems, setVisibleItems] = useState(new Set());
        const [editingNoteTs, setEditingNoteTs] = useState(null);
        const revealTimerRef = useRef(null);
        const tabClickTimerRef = useRef({});
        const tabClickCountRef = useRef({});
        const isLoadingMoreRef = useRef(false);
        const hasMoreRef = useRef(false);
        const scrollRestoreRef = useRef(0);
        const sentinelRef = useRef(null);
        const observerRef = useRef(null);
        const isFullscreenRef = useRef(false);
        const fullscreenGridRef = useRef(null);
        const esRef = useRef(null);
        const loadNotesAbortControllerRef = useRef(null);
        const reloadActiveNotesRef = useRef(null);
        const pendingSyncReloadRef = useRef(false);

        const scrollToNoteAfterTabSwitchRef = useRef(null);

        const tabCacheRef = useRef({});

        const inputRef = useRef(null);
        const listRef = useRef(null);
        const searchInputRef = useRef(null);
        const activeMatchRef = useRef(null);
        const mRef = useRef(m);
        const activeTabRef = useRef(activeTab);
        const headerRef = useRef(null);
        const sendBtnRef = useRef(null);
        const longPressTimerRef = useRef(null);
        const shouldAutoScrollRef = useRef(true);
        const dragCounterRef = useRef(0);
        const panelRef = useRef(null);
        const currentOffsetRef = useRef(0);
        const fullContentFallbackRef = useRef({});
        const [sending, setSending] = useState(false);
        // ===== [修改] 側邊欄寬度 state / ref（px）+ 展開狀態 =====
        const [panelWidth, setPanelWidth] = useState(loadPanelWidth);
        const panelWidthRef = useRef(panelWidth);
        const panelResizeDragRef = useRef(null);
        const [panelOpen, setPanelOpen] = useState(loadPanelOpen);
        // ===== [/新增] =====
        const pendingNoteTsRef = useRef(null);
        const pendingUsernameRef = useRef('Guest');

        try {
            const snap = HFS.useSnapState();
            const snapUser = snap && snap.username ? String(snap.username) : '';
            currentSnapUser = snapUser;
            currentIsAdmin = Boolean(snap && (snap.isAdmin === true || snapUser === 'admin'));
            pendingUsernameRef.current = snapUser || 'Guest';
            isGuest = !snapUser;
        } catch {}

        const categoryList = useMemo(() => {
            const cats = new Set();
            cats.add('');
            for (const tab of tabs) {
                const cat = categories[tab] || '';
                cats.add(cat);
            }
            const allCats = Array.from(cats);
            if (categoryOrder.length > 0) {
                const ordered = categoryOrder.filter(c => allCats.includes(c));
                const unordered = allCats.filter(c => !ordered.includes(c) && c !== '');
                return ['', ...ordered, ...unordered];
            }
            const sorted = allCats.sort();
            const emptyIndex = sorted.indexOf('');
            if (emptyIndex > 0) {
                sorted.splice(emptyIndex, 1);
                sorted.unshift('');
            }
            return sorted;
        }, [tabs, categories, categoryOrder]);

        const filteredTabs = useMemo(() => {
            if (!activeCategory) return tabs;
            if (activeCategory === '') return tabs;
            const matched = tabs.filter(tab => (categories[tab] || '') === activeCategory);
            const order = categoryTabOrders[activeCategory] || [];
            if (!order.length) return matched;
            const rank = new Map(order.map((name, index) => [name, index]));
            const globalRank = new Map(tabs.map((name, index) => [name, index]));
            return matched.sort((a, b) => {
                const ra = rank.has(a) ? rank.get(a) : 1e9;
                const rb = rank.has(b) ? rank.get(b) : 1e9;
                if (ra !== rb) return ra - rb;
                return (globalRank.get(a) || 0) - (globalRank.get(b) || 0);
            });
        }, [tabs, categories, activeCategory, categoryTabOrders]);

        const getCategoryDisplayName = useCallback((cat) => {
            if (!cat) return 'All';
            return categoryNames[cat] || cat;
        }, [categoryNames]);

        useEffect(() => {
            const handleResize = () => {
                setIsMobile(window.innerWidth <= 768);
                // 寬度已用 px 記錄：視窗比例變化時不重新換算，只做不超出視窗的顯示保護
                applyPanelWidthToDom(panelWidthRef.current);
            };
            handleResize();
            window.addEventListener('resize', handleResize);
            return () => window.removeEventListener('resize', handleResize);
        }, []);

        useEffect(() => { mRef.current = m; }, [m]);

        // 輸入框隨內容自動加高（Safari 也需要，換行後才會量到正確 scrollHeight）
        useEffect(() => {
            const ta = inputRef.current;
            if (!ta) return;
            ta.style.height = 'auto';
            const raf = requestAnimationFrame(() => {
                if (!ta.isConnected) return;
                ta.style.height = Math.min(ta.scrollHeight, 160) + 'px';
            });
            return () => cancelAnimationFrame(raf);
        }, [m]);
        useEffect(() => { activeTabRef.current = activeTab; }, [activeTab]);
        useEffect(() => { hasMoreRef.current = hasMore; }, [hasMore]);
        useEffect(() => { isLoadingMoreRef.current = loadingMore; }, [loadingMore]);
        useEffect(() => { currentOffsetRef.current = currentOffset; }, [currentOffset]);
        useEffect(() => { isFullscreenRef.current = isFullscreen; }, [isFullscreen]);
        useEffect(() => { globalActiveTab = activeTab; }, [activeTab]);

        // ===== [修改] 套用 panel 寬度（px）+ body class 同步 =====
        useEffect(() => { panelWidthRef.current = panelWidth; }, [panelWidth]);

        useEffect(() => {
            applyPanelWidthToDom(panelWidth);
        }, [panelWidth]);

        useEffect(() => {
            document.body.classList.add('note-panel-layout');
            document.body.classList.toggle('note-panel-open', panelOpen);
            savePanelOpen(panelOpen);   // [新增] 持久化展開狀態
            return () => {
                document.body.classList.remove('note-panel-layout', 'note-panel-open');
            };
        }, [panelOpen]);
        // ===== [/新增] =====

        useEffect(() => {
            if (filteredTabs.length > 0 && !filteredTabs.includes(activeTab)) {
                setActiveTab(filteredTabs[0]);
                try {
                    localStorage.setItem(CACHE_ACTIVE_TAB, filteredTabs[0]);
                } catch {}
            }
            if (filteredTabs.length === 0) {
                setActiveTab('');
            }
        }, [filteredTabs, activeTab]);

        useEffect(() => {
            try {
                localStorage.setItem(CACHE_INPUT_TEXT, m);
            } catch {}
        }, [m]);

        useEffect(() => {
            if (!activeTab) return;

            const cached = tabCacheRef.current[activeTab];
            if (cached && (Date.now() - cached.timestamp < CACHE_TTL)) {
                setNotes(cached.notes);
                setThumbMap(cached.thumbMap);
                setAttNames(cached.attNames);
                setHasMore(cached.hasMore);
                setCurrentOffset(cached.offset);
                if (cached.thumbFormat) setThumbFormat(cached.thumbFormat);
            } else {
                setNotes([]);
                setHasMore(false);
                setCurrentOffset(0);
                setThumbMap({});
                setAttNames({});
                fullContentFallbackRef.current = {};
            }

            if (loadNotesAbortControllerRef.current) {
                loadNotesAbortControllerRef.current.abort();
                loadNotesAbortControllerRef.current = null;
            }

            if (observerRef.current) {
                observerRef.current.disconnect();
                observerRef.current = null;
            }

            setOtherTabData({});

            if (listRef.current) {
                listRef.current.scrollTop = 0;
            }

            setSearchTerm('');
            setShowSearch(false);
            setStarFilterActive(false);
            setFullscreenStarFilter(false);
            setSearchResults([]);
            setSearchLoadedAll(false);
            setSearchProgress(0);
            setIsSearchingAll(false);
            setEditingNoteTs(null);
            if (loadNotesAbortControllerRef.current) {
                loadNotesAbortControllerRef.current.abort();
                loadNotesAbortControllerRef.current = null;
            }

            Object.keys(tabClickTimerRef.current).forEach(key => {
                if (key.startsWith('timeout_')) {
                    clearTimeout(tabClickTimerRef.current[key]);
                }
            });

            globalEditingNoteTs = null;
            globalEditingTab = null;
            globalEditTextareaRef = null;
            globalEditValue = '';
            globalSetEditValue = null;
            globalActiveTab = '';

            pendingNoteTsRef.current = null;

            try {
                if (activeTab) {
                    localStorage.setItem(CACHE_ACTIVE_TAB, activeTab);
                }
            } catch {}

            const pendingScrollTs = scrollToNoteAfterTabSwitchRef.current;
            if (pendingScrollTs) {
                shouldAutoScrollRef.current = false;
            } else {
                shouldAutoScrollRef.current = true;
            }

            loadNotes(activeTab, false);
            setupSSE(activeTab);

            if (!pendingScrollTs) {
                let scrollAttempts = 0;
                const maxAttempts = 3;
                const persistentScroll = () => {
                    if (isFullscreen) return;
                    if (scrollAttempts >= maxAttempts) return;
                    if (!listRef.current) return;
                    if (scrollToNoteAfterTabSwitchRef.current) return;
                    listRef.current.scrollTop = listRef.current.scrollHeight;
                    scrollAttempts++;
                    setTimeout(persistentScroll, 100);
                };
                setTimeout(persistentScroll, 300);
            }
        }, [activeTab, isFullscreen]);

        useEffect(() => {
            return () => {
                if (observerRef.current) {
                    observerRef.current.disconnect();
                    observerRef.current = null;
                }
                if (loadNotesAbortControllerRef.current) {
                    loadNotesAbortControllerRef.current.abort();
                    loadNotesAbortControllerRef.current = null;
                }
                if (esRef.current) {
                    esRef.current.then?.(v => v?.close?.()).catch?.(() => {});
                    esRef.current = null;
                }
                globalEditingNoteTs = null;
                globalEditingTab = null;
                globalEditTextareaRef = null;
                globalEditValue = '';
                globalSetEditValue = null;
                globalActiveTab = '';
                tabCacheRef.current = {};
                fullContentFallbackRef.current = {};
            };
        }, []);

        const setupSSE = useCallback((tab) => {
            if (esRef.current) {
                esRef.current.then?.(v => v?.close?.()).catch?.(() => {});
                esRef.current = null;
            }
            try {
                esRef.current = HFS.getNotifications('notes', (e, data) => {
                    if (!data) return;
                    const currentAccount = pendingUsernameRef.current || 'Guest';
                    const isRegularAccount = currentAccount !== 'Guest' && !currentIsAdmin;

                    if (e === 'tabsReordered') {
                        if (data.tabs && Array.isArray(data.tabs)) {
                            setTabs(data.tabs);
                            if (data.categories) {
                                setCategories(data.categories);
                            }
                            if (data.categoryOrder) {
                                setCategoryOrder(data.categoryOrder);
                                try {
                                    localStorage.setItem(CACHE_CATEGORY_ORDER, JSON.stringify(data.categoryOrder));
                                } catch {}
                            }
                            if (data.categoryNames) {
                                setCategoryNames(data.categoryNames);
                            }
                            if (data.categoryTabOrders) {
                                setCategoryTabOrders(data.categoryTabOrders);
                            }
                            const currentTab = activeTabRef.current;
                            if (currentTab && !data.tabs.includes(currentTab)) {
                                const sameCategoryTabs = data.tabs.filter(tab =>
                                    (data.categories || {})[tab] === (data.categories || {})[currentTab]
                                );
                                setActiveTab(sameCategoryTabs.length > 0 ? sameCategoryTabs[0] : data.tabs[0] || '');
                            }
                        }
                        return;
                    }

                    if (e === 'tabRenamed') {
                        setTabNames(prev => {
                            const updated = { ...prev };
                            if (data.newName === data.tab || !data.newName) {
                                delete updated[data.tab];
                            } else {
                                updated[data.tab] = data.newName;
                            }
                            return updated;
                        });
                        return;
                    }

                    if (e === 'categoryUpdated') {
                        if (data.tab && data.category !== undefined) {
                            setCategories(prev => {
                                const updated = { ...prev };
                                if (data.category) {
                                    updated[data.tab] = data.category;
                                } else {
                                    delete updated[data.tab];
                                }
                                return updated;
                            });
                        }
                        return;
                    }

                    if (e === 'categoryNameUpdated') {
                        setCategoryNames(prev => {
                            const updated = { ...prev };
                            if (data.newCategory && data.newCategory !== data.oldCategory) {
                                updated[data.oldCategory] = data.newCategory;
                            } else {
                                delete updated[data.oldCategory];
                            }
                            return updated;
                        });
                        return;
                    }

                    if (e === 'categoryOrderUpdated') {
                        setCategoryOrder(data.order);
                        try {
                            localStorage.setItem(CACHE_CATEGORY_ORDER, JSON.stringify(data.order));
                        } catch {}
                        return;
                    }

                    if (e === 'renameNoteTs') {
                        if (data.tab !== activeTabRef.current) return;
                        const finalTs = data.newTs || data.oldTs;
                        setNotes(prev => prev.map(n =>
                            n.ts === data.oldTs ? { ...n, ts: finalTs, _rev: Date.now() } : n
                        ));
                        setSearchResults(prev => prev.map(n =>
                            n.ts === data.oldTs ? { ...n, ts: finalTs, _rev: Date.now() } : n
                        ));
                        return;
                    }

                    if (!data.tab) return;
                    if (data.tab !== activeTabRef.current) return;

                    if (e === 'newNote') {
                        shouldAutoScrollRef.current = true;
                        const noteData = {
                            ...data,
                            _tab: activeTabRef.current,
                            s: data.m ? data.m.substring(0, 200) : '',
                            hasMore: data.m ? data.m.length > 200 : false,
                            m: data.m
                        };
                        setNotes(prev => {
                            const pendingTs = pendingNoteTsRef.current;
                            if (pendingTs) {
                                const idx = prev.findIndex(n => n.ts === pendingTs);
                                if (idx !== -1) {
                                    const next = prev.slice();
                                    next[idx] = noteData;
                                    pendingNoteTsRef.current = null;
                                    return next;
                                }
                            }
                            const exists = prev.some(n => n.ts === data.ts);
                            if (exists) return prev;
                            return [...prev, noteData];
                        });
                        loadTabs();
                        if (isFullscreenRef.current && !isMobile) {
                            setTimeout(() => {
                                const container = document.querySelector('.note-fullscreen-column-active .note-items.note-items-fullscreen');
                                if (container) {
                                    container.scrollTop = container.scrollHeight;
                                }
                            }, 100);
                        }
                    } else if (e === 'updateNote') {
                        setNotes(prev => prev.map(n => n.ts === data.ts ? {
                            ...n,
                            m: data.m,
                            s: data.m ? data.m.substring(0, 200) : '',
                            hasMore: data.m ? data.m.length > 200 : false,
                            collapsed: isRegularAccount ? n.collapsed : data.collapsed,
                            _rev: Date.now()
                        } : n));
                    } else if (e === 'toggleStar') {
                        setNotes(prev => prev.map(n => n.ts === data.ts ? { ...n, starred: data.starred } : n));
                    } else if (e === 'toggleCollapse') {
                        if (data.global === true && isRegularAccount) return;
                        setNotes(prev => prev.map(n => n.ts === data.ts ? { ...n, collapsed: data.collapsed } : n));
                    } else if (e === 'userCollapse') {
                        if (data.username === currentAccount) {
                            setNotes(prev => prev.map(n => n.ts === data.ts ? { ...n, collapsed: data.collapsed } : n));
                        }
                    } else if (e === 'collapseAll') {
                        if (data.global === true && isRegularAccount) return;
                        if (!data.tab || data.tab === activeTabRef.current) {
                            setNotes(prev => prev.map(n => ({ ...n, collapsed: true })));
                            // 即使 note 的 collapsed 已經是 true，也強制前端清掉本地展開狀態
                            setCollapseSignal(v => v + 1);
                        }
                    } else if (e === 'syncApplied') {
                        if (globalEditingNoteTs) {
                            pendingSyncReloadRef.current = true;
                        } else {
                            loadTabs();
                            reloadActiveNotesRef.current?.(activeTabRef.current, false);
                        }
                    } else if (e === 'deleteNote') {
                        setNotes(prev => prev.filter(n => n.ts !== data.ts));
                        loadTabs();
                    } else if (e === 'tabCleared' && data.tab === activeTabRef.current) {
                        fullContentFallbackRef.current = {};
                        setNotes([]);
                        setHasMore(false);
                        setCurrentOffset(0);
                        delete tabCacheRef.current[data.tab];
                        loadTabs();
                    } else if (e === 'notesMerged') {
                        if (data.tab === activeTabRef.current) {
                            fullContentFallbackRef.current = {};
                            setNotes([]);
                            setHasMore(false);
                            setCurrentOffset(0);
                            delete tabCacheRef.current[data.tab];
                            reloadActiveNotesRef.current?.(data.tab, false);
                        }
                        loadTabs();
                    }
                });
            } catch (e) {}
        }, []);

        useEffect(() => {
            if (!activeTab) return;
            setupSSE(activeTab);
        }, [activeTab, setupSSE]);

        useEffect(() => {
            if (renamingTab && renameInputRef.current) {
                renameInputRef.current.focus();
                renameInputRef.current.select();
            }
        }, [renamingTab]);

        useEffect(() => {
            if (renamingCategory && categoryRenameInputRef.current) {
                categoryRenameInputRef.current.focus();
                categoryRenameInputRef.current.select();
            }
        }, [renamingCategory]);

        useEffect(() => {
            localStorage.setItem('notes_fontSize', fontSize);
        }, [fontSize]);

        useEffect(() => {
            const originalOverflow = document.body.style.overflow;
            const originalTouchAction = document.body.style.touchAction;
            const originalOverscrollBehavior = document.body.style.overscrollBehavior;

            // 只有手機全屏 Notes 才鎖住背景；桌面/平板的分割面板不能鎖，
            // 否則左側主頁面無法滾動、也無法拖動內容。
            if (!isFullscreen && isMobile) {
                document.body.style.overflow = 'hidden';
                document.body.style.touchAction = 'none';
                document.body.style.overscrollBehavior = 'contain';
            }

            return () => {
                if (!isFullscreen && isMobile) {
                    document.body.style.overflow = originalOverflow;
                    document.body.style.touchAction = originalTouchAction;
                    document.body.style.overscrollBehavior = originalOverscrollBehavior;
                }
            };
        }, [isFullscreen, isMobile]);

        useEffect(() => {
            const btn = sendBtnRef.current;
            if (!btn) return;

            const handlePointerDown = () => {
                if (isGuest) { HFS.toast('Please login to upload files', 'info'); return; }
                longPressTimerRef.current = setTimeout(async () => {
                    try {
                        const files = await createFilePicker('*');
                        HFS.toast(`Uploading ${files.length} file(s)...`, 'info');

                        let allMarks = '';
                        for (const file of files) {
                            try {
                                const result = await uploadFile(file);
                                const displayName = result.displayName || result.name || file.name;
                                if (result.isImage) {
                                    allMarks += `[img:${result.fileId}]`;
                                } else if (result.isVideo) {
                                    allMarks += `[mov:${result.fileId}:${displayName}]`;
                                } else if (result.isAudio) {
                                    allMarks += `[mov:${result.fileId}:${displayName}]`;
                                } else {
                                    allMarks += `[att:${result.fileId}:${displayName}]`;
                                }
                            } catch (e) {
                                HFS.toast(`Failed to upload "${file.name}": ${e.message || 'error'}`, 'error');
                            }
                        }

                        if (globalEditingNoteTs && globalSetEditValue && globalEditTextareaRef && globalEditTextareaRef.current) {
                            const textarea = globalEditTextareaRef.current;
                            const start = textarea.selectionStart;
                            const end = textarea.selectionEnd;
                            const currentVal = globalEditValue;
                            const newVal = currentVal.slice(0, start) + allMarks + currentVal.slice(end);
                            globalSetEditValue(newVal);
                            globalEditValue = newVal;
                            setTimeout(() => {
                                textarea.focus();
                                const pos = start + allMarks.length;
                                textarea.setSelectionRange(pos, pos);
                            }, 50);
                        } else if (allMarks) {
                            const textarea = inputRef.current;
                            if (textarea) {
                                const start = textarea.selectionStart;
                                const end = textarea.selectionEnd;
                                const newVal = mRef.current.slice(0, start) + allMarks + mRef.current.slice(end);
                                sm(newVal);
                                setTimeout(() => {
                                    textarea.focus();
                                    const pos = start + allMarks.length;
                                    textarea.setSelectionRange(pos, pos);
                                }, 50);
                            } else {
                                sm(prev => prev + allMarks);
                            }
                        }
                        if (allMarks) {
                            HFS.toast(`${files.length} file(s) uploaded`, 'success');
                        }
                    } catch (e) {
                        if (e.message !== 'No file selected') {
                            HFS.toast('Failed to upload file(s)', 'error');
                        }
                    }
                }, 600);
            };

            const handlePointerUp = () => {
                if (longPressTimerRef.current) {
                    clearTimeout(longPressTimerRef.current);
                    longPressTimerRef.current = null;
                }
            };

            btn.addEventListener('pointerdown', handlePointerDown);
            btn.addEventListener('pointerup', handlePointerUp);
            btn.addEventListener('pointerleave', handlePointerUp);

            return () => {
                btn.removeEventListener('pointerdown', handlePointerDown);
                btn.removeEventListener('pointerup', handlePointerUp);
                btn.removeEventListener('pointerleave', handlePointerUp);
                if (longPressTimerRef.current) {
                    clearTimeout(longPressTimerRef.current);
                }
            };
        }, []);

        const handlePaste = useCallback(async (e) => {
            if (isGuest) return;

            const clipboard = e.clipboardData;
            if (!clipboard) return;

            const items = clipboard.items;
            const imageFiles = [];
            if (items) {
                for (const item of items) {
                    if (item.kind === 'file' && item.type.startsWith('image/')) {
                        const f = item.getAsFile();
                        if (f) imageFiles.push(f);
                    }
                }
            }

            const target = e.target;

            if (imageFiles.length > 0) {
                e.preventDefault();
                const start = target.selectionStart ?? 0;
                const end = target.selectionEnd ?? 0;

                HFS.toast(`Uploading ${imageFiles.length} image(s)...`, 'info');
                let marks = '';
                for (const file of imageFiles) {
                    try {
                        const result = await uploadFile(file);
                        marks += `[img:${result.fileId}]`;
                    } catch (err) {
                        HFS.toast('Failed to upload pasted image', 'error');
                    }
                }
                if (!marks) return;

                const isMainInput = target === inputRef.current;
                if (isMainInput) {
                    const newVal = mRef.current.slice(0, start) + marks + mRef.current.slice(end);
                    sm(newVal);
                } else if (globalSetEditValue && globalEditTextareaRef?.current === target) {
                    const cur = globalEditValue;
                    const newVal = cur.slice(0, start) + marks + cur.slice(end);
                    globalSetEditValue(newVal);
                    globalEditValue = newVal;
                } else {
                    return;
                }
                setTimeout(() => {
                    target.focus();
                    const pos = start + marks.length;
                    target.setSelectionRange(pos, pos);
                }, 50);
                HFS.toast(`${imageFiles.length} image(s) uploaded`, 'success');
                return;
            }

            const html = clipboard.getData('text/html');
            const plain = clipboard.getData('text/plain');

            let finalText = plain || '';

            if (html && /<img\b/i.test(html)) {
                try {
                    const doc = new DOMParser().parseFromString(html, 'text/html');
                    const out = [];
                    const blockTags = new Set([
                        'P', 'DIV', 'BR', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
                        'BLOCKQUOTE', 'PRE', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER',
                        'TABLE', 'UL', 'OL', 'HR'
                    ]);

                    const walk = (node) => {
                        if (node.nodeType === Node.TEXT_NODE) {
                            const t = node.textContent;
                            if (t) out.push(t);
                            return;
                        }
                        if (node.nodeType !== Node.ELEMENT_NODE) return;

                        const tag = node.tagName.toUpperCase();

                        if (tag === 'IMG') {
                            const src = node.getAttribute('src') || '';
                            if (src) {
                                out.push('\n' + src + '\n');
                            }
                            return;
                        }

                        if (tag === 'BR') {
                            out.push('\n');
                            return;
                        }

                        const isBlock = blockTags.has(tag);
                        if (isBlock && out.length > 0 && !out[out.length - 1].endsWith('\n')) {
                            out.push('\n');
                        }
                        for (const child of node.childNodes) {
                            walk(child);
                        }
                        if (isBlock && out.length > 0 && !out[out.length - 1].endsWith('\n')) {
                            out.push('\n');
                        }
                    };

                    for (const child of doc.body.childNodes) {
                        walk(child);
                    }

                    let reconstructed = out.join('');
                    reconstructed = reconstructed.replace(/\n{3,}/g, '\n\n').trim();

                    if (reconstructed) {
                        finalText = reconstructed;
                    }
                } catch (err) {
                    finalText = plain || '';
                }
            }

            if (!finalText) return;

            e.preventDefault();
            const start = target.selectionStart ?? 0;
            const end = target.selectionEnd ?? 0;

            const isMainInput = target === inputRef.current;
            if (isMainInput) {
                const newVal = mRef.current.slice(0, start) + finalText + mRef.current.slice(end);
                sm(newVal);
            } else if (globalSetEditValue && globalEditTextareaRef?.current === target) {
                const cur = globalEditValue;
                const newVal = cur.slice(0, start) + finalText + cur.slice(end);
                globalSetEditValue(newVal);
                globalEditValue = newVal;
            } else {
                return;
            }
            setTimeout(() => {
                target.focus();
                const pos = start + finalText.length;
                target.setSelectionRange(pos, pos);
            }, 50);
        }, []);

        useEffect(() => {
            const panel = panelRef.current;
            if (!panel) return;

            const handleDragEnter = (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (isGuest) return;
                dragCounterRef.current++;
                if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
                    setIsDragging(true);
                }
            };

            const handleDragOver = (e) => {
                e.preventDefault();
                e.stopPropagation();
            };

            const handleDragLeave = (e) => {
                e.preventDefault();
                e.stopPropagation();
                dragCounterRef.current--;
                if (dragCounterRef.current <= 0) {
                    dragCounterRef.current = 0;
                    setIsDragging(false);
                }
            };

            const handleDrop = async (e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragging(false);
                dragCounterRef.current = 0;
                if (isGuest) { HFS.toast('Please login to upload files', 'info'); return; }

                const files = Array.from(e.dataTransfer.files);
                if (files.length === 0) {
                    HFS.toast('No files dropped', 'error');
                    return;
                }

                for (const file of files) {
                    if (file.size > 200 * 1024 * 1024) {
                        HFS.toast(`File "${file.name}" too large (max 200MB)`, 'error');
                        return;
                    }
                }

                try {
                    HFS.toast(`Uploading ${files.length} file(s)...`, 'info');

                    let allMarks = '';
                    for (const file of files) {
                        try {
                            const result = await uploadFile(file);
                            const displayName = result.displayName || result.name || file.name;
                            if (result.isImage) {
                                allMarks += `[img:${result.fileId}]`;
                            } else if (result.isVideo) {
                                allMarks += `[mov:${result.fileId}:${displayName}]`;
                            } else if (result.isAudio) {
                                allMarks += `[mov:${result.fileId}:${displayName}]`;
                            } else {
                                allMarks += `[att:${result.fileId}:${displayName}]`;
                            }
                        } catch (e) {
                            HFS.toast(`Failed to upload "${file.name}": ${e.message || 'error'}`, 'error');
                        }
                    }

                    if (allMarks) {
                        if (globalEditingNoteTs && globalSetEditValue && globalEditTextareaRef && globalEditTextareaRef.current) {
                            const textarea = globalEditTextareaRef.current;
                            const start = textarea.selectionStart;
                            const end = textarea.selectionEnd;
                            const currentVal = globalEditValue;
                            const newVal = currentVal.slice(0, start) + allMarks + currentVal.slice(end);
                            globalSetEditValue(newVal);
                            globalEditValue = newVal;
                            setTimeout(() => {
                                textarea.focus();
                                const pos = start + allMarks.length;
                                textarea.setSelectionRange(pos, pos);
                            }, 50);
                        } else {
                            const textarea = inputRef.current;
                            if (textarea) {
                                const start = textarea.selectionStart;
                                const end = textarea.selectionEnd;
                                const newVal = mRef.current.slice(0, start) + allMarks + mRef.current.slice(end);
                                sm(newVal);
                                setTimeout(() => {
                                    textarea.focus();
                                    const pos = start + allMarks.length;
                                    textarea.setSelectionRange(pos, pos);
                                }, 50);
                            } else {
                                sm(prev => prev + allMarks);
                            }
                        }
                        HFS.toast(`${files.length} file(s) uploaded`, 'success');
                    }
                } catch (e) {
                    HFS.toast('Failed to upload files', 'error');
                }
            };

            panel.addEventListener('dragenter', handleDragEnter);
            panel.addEventListener('dragover', handleDragOver);
            panel.addEventListener('dragleave', handleDragLeave);
            panel.addEventListener('drop', handleDrop);

            return () => {
                panel.removeEventListener('dragenter', handleDragEnter);
                panel.removeEventListener('dragover', handleDragOver);
                panel.removeEventListener('dragleave', handleDragLeave);
                panel.removeEventListener('drop', handleDrop);
            };
        }, []);

        useEffect(() => {
            if (!isMobile) return;

            const handleVisualViewport = () => {
                const viewport = window.visualViewport;
                if (!viewport || !headerRef.current) return;

                const headerHeight = headerRef.current.offsetHeight;
                const panelTop = headerRef.current.closest('.note-panel')?.getBoundingClientRect().top || 0;

                if (viewport.height < window.innerHeight) {
                    const offsetTop = Math.max(0, panelTop);
                    headerRef.current.style.position = 'sticky';
                    headerRef.current.style.top = offsetTop + 'px';
                    headerRef.current.style.zIndex = '10';
                    headerRef.current.style.background = 'var(--bg)';

                    const searchBar = headerRef.current.nextElementSibling;
                    if (searchBar && searchBar.classList.contains('note-search-bar')) {
                        const nextTabs = searchBar.nextElementSibling;
                        if (nextTabs && nextTabs.classList.contains('note-tabs-container')) {
                            nextTabs.style.position = 'sticky';
                            nextTabs.style.top = (offsetTop + headerRef.current.offsetHeight + searchBar.offsetHeight) + 'px';
                            nextTabs.style.zIndex = '10';
                            nextTabs.style.background = 'var(--bg)';
                        }
                    } else {
                        const tabsContainer = searchBar?.nextElementSibling || headerRef.current.nextElementSibling;
                        if (tabsContainer && tabsContainer.classList.contains('note-tabs-container')) {
                            tabsContainer.style.position = 'sticky';
                            tabsContainer.style.top = (offsetTop + headerRef.current.offsetHeight) + 'px';
                            tabsContainer.style.zIndex = '10';
                            tabsContainer.style.background = 'var(--bg)';
                        }
                    }
                } else {
                    if (headerRef.current) {
                        headerRef.current.style.position = '';
                        headerRef.current.style.top = '';
                        headerRef.current.style.zIndex = '';
                        headerRef.current.style.background = '';
                    }
                    const containers = document.querySelectorAll('.note-tabs-container, .note-search-bar');
                    containers.forEach(el => {
                        el.style.position = '';
                        el.style.top = '';
                        el.style.zIndex = '';
                        el.style.background = '';
                    });
                }
            };

            if (window.visualViewport) {
                window.visualViewport.addEventListener('resize', handleVisualViewport);
                window.visualViewport.addEventListener('scroll', handleVisualViewport);
            }

            return () => {
                if (window.visualViewport) {
                    window.visualViewport.removeEventListener('resize', handleVisualViewport);
                    window.visualViewport.removeEventListener('scroll', handleVisualViewport);
                }
            };
        }, [isMobile, showSearch]);

        // 面板高度貼合 visualViewport：修正 iPad Safari 的 100vh、
        // 工具列收合與螢幕鍵盤造成的輸入框浮空／被遮擋。
        useEffect(() => {
            const vv = window.visualViewport;
            const panel = panelRef.current;
            if (!vv || !panel) return;
            let raf = 0;
            const apply = () => {
                const visibleTop = vv.offsetTop || 0;
                const visibleBottom = visibleTop + vv.height;
                const panelTop = panel.getBoundingClientRect().top;
                const h = Math.max(0, Math.round(visibleBottom - panelTop));
                if (h > 0) panel.style.height = h + 'px';
            };
            const schedule = () => {
                cancelAnimationFrame(raf);
                raf = requestAnimationFrame(apply);
            };

            vv.addEventListener('resize', schedule);
            vv.addEventListener('scroll', schedule);

            let ro = null;
            const treeNav = document.querySelector('.hfs-tree-nav');
            if (window.ResizeObserver && treeNav) {
                ro = new ResizeObserver(schedule);
                ro.observe(treeNav);
            }

            let mo = null;
            if (window.MutationObserver) {
                mo = new MutationObserver(schedule);
                mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
            }

            schedule();
            return () => {
                cancelAnimationFrame(raf);
                vv.removeEventListener('resize', schedule);
                vv.removeEventListener('scroll', schedule);
                if (ro) ro.disconnect();
                if (mo) mo.disconnect();
                panel.style.height = '';
            };
        }, []);

        const getTabDisplayName = useCallback((tabKey) => {
            return tabNames[tabKey] || tabKey;
        }, [tabNames]);

        // ===== [修改] 側邊欄拖拽調寬 handlers（px、貼右側往左拖變寬）=====
        const handlePanelResizeStart = useCallback((e) => {
            if (isFullscreenRef.current) return;
            if (window.innerWidth <= 768) return;
            if (window.matchMedia('(orientation: portrait)').matches) return;
            e.preventDefault();
            e.stopPropagation();
            const vw = window.innerWidth;
            const visualWidth = clampPanelWidth(panelWidthRef.current, vw);
            panelResizeDragRef.current = {
                startX: e.clientX,
                startWidth: visualWidth,
                vw,
                lastWidth: visualWidth,
                moved: false
            };
            try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
            document.body.classList.add('note-panel-resizing');
        }, []);

        const handlePanelResizeMove = useCallback((e) => {
            const d = panelResizeDragRef.current;
            if (!d) return;
            const dx = e.clientX - d.startX;
            if (!d.moved) {
                if (Math.abs(dx) < 3) return;
                d.moved = true;
            }
            e.preventDefault();
            // 往左拖變寬：以 px 直接加減，不受頁面比例影響
            let next = d.startWidth - dx;
            next = clampPanelWidth(next, d.vw);
            d.lastWidth = next;
            document.body.style.setProperty('--note-panel-width', next + 'px');
        }, []);

        const handlePanelResizeEnd = useCallback((e) => {
            const d = panelResizeDragRef.current;
            if (!d) return;
            panelResizeDragRef.current = null;
            try { e.currentTarget.releasePointerCapture(e.pointerId); } catch {}
            document.body.classList.remove('note-panel-resizing');
            if (!d.moved) return;
            const finalWidth = clampPanelWidth(d.lastWidth);
            setPanelWidth(finalWidth);
            savePanelWidth(finalWidth);
        }, []);
        // ===== [/修改] =====
        const handleClose = () => {
            document.body.style.overflow = '';
            document.body.style.touchAction = '';
            document.body.style.overscrollBehavior = '';

            // 立即移除讓位 class，避免面板卸載後主界面仍被推開
            document.body.classList.remove('note-panel-layout', 'note-panel-open', 'note-panel-resizing');

            // 同步隱藏面板本體：即使卸載被延後一幀，也不會出現透明面板壓在頁面上的畫面
            if (panelRef.current) {
                panelRef.current.style.display = 'none';
            }

            if (observerRef.current) {
                observerRef.current.disconnect();
                observerRef.current = null;
            }
            if (loadNotesAbortControllerRef.current) {
                loadNotesAbortControllerRef.current.abort();
                loadNotesAbortControllerRef.current = null;
            }
            if (esRef.current) {
                esRef.current.then?.(v => v?.close?.()).catch?.(() => {});
                esRef.current = null;
            }
            globalEditingNoteTs = null;
            globalEditingTab = null;
            globalEditTextareaRef = null;
            globalEditValue = '';
            globalSetEditValue = null;
            globalActiveTab = '';
            setEditingNoteTs(null);
            // 直接卸載，不做收起動畫：避免動畫期間面板透明化與頁面重叠的一刹那
            onClose();
        };

        // [已移除] 點擊面板外部自動關閉：改為僅能透過標題列 × 按鈕關閉
        const toggleFullscreen = useCallback(() => {
            if (isMobile) {
                HFS.toast('Fullscreen mode not available on mobile', 'info');
                return;
            }

            const el = document.documentElement;

            if (!isFullscreenRef.current) {
                el.requestFullscreen?.()
                    .then(() => {
                        setIsFullscreen(true);
                        setFullscreenStarFilter(false);
                        setTimeout(() => {
                            const container = document.querySelector('.note-fullscreen-column-active .note-items.note-items-fullscreen');
                            if (container) {
                                container.scrollTop = container.scrollHeight;
                            }
                        }, 400);
                    })
                    .catch(err => {
                        HFS.toast("Enter fullscreen failed: " + err, 'error');
                    });
            } else {
                document.exitFullscreen?.();
                setIsFullscreen(false);
                setFullscreenStarFilter(false);
            }
        }, [isMobile]);

        const sanitizeText = useCallback((text) => {
            if (!text) return '';
            return text
                .replace(/\x00/g, '')
                .replace(/[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
                .replace(/\u200B/g, '')
                .replace(/[\u200C\u200D]/g, '')
                .replace(/\uFEFF/g, '')
                .replace(/[\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F]/g, '')
                .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')
                .normalize('NFC');
        }, []);

        const handleSubmit = useCallback(() => {
            if (editingNoteTs) {
                HFS.toast('Please finish editing current note first', 'info');
                return;
            }
            if (sending) return;

            const currentM = mRef.current;
            const currentTab = activeTabRef.current;
            const trim = currentM.trim();
            if (!trim) return;

            setSending(true);
            sm('');
            try { localStorage.removeItem(CACHE_INPUT_TEXT); } catch {}
            if (inputRef.current) {
                inputRef.current.style.height = 'auto';
            }

            const pendingTs = `__pending_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            pendingNoteTsRef.current = pendingTs;
            const pendingUser = pendingUsernameRef.current || 'Guest';
            const pendingNote = {
                ts: pendingTs,
                u: pendingUser,
                m: trim,
                s: trim.substring(0, 200),
                hasMore: trim.length > 200,
                starred: false,
                collapsed: false,
                _tab: currentTab,
                _pending: true
            };
            setNotes(prev => [...prev, pendingNote]);
            shouldAutoScrollRef.current = true;
            setTimeout(() => {
                if (listRef.current) {
                    listRef.current.scrollTop = listRef.current.scrollHeight;
                }
            }, 30);

            const doSend = async () => {
                try {
                    const sanitizedM = sanitizeText(trim);
                    if (!sanitizedM) {
                        sm(currentM);
                        setNotes(prev => prev.filter(n => n.ts !== pendingTs));
                        if (pendingNoteTsRef.current === pendingTs) pendingNoteTsRef.current = null;
                        return;
                    }

                    const res = await fetch('/~/api/notes/add', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ m: sanitizedM, tab: currentTab })
                    });
                    if (!res.ok) {
                        sm(currentM);
                        try { localStorage.setItem(CACHE_INPUT_TEXT, currentM); } catch {}
                        if (res.status === 429) HFS.toast('Please wait before adding another note', 'error');
                        else if (res.status === 400) HFS.toast('Invalid input', 'error');
                        else HFS.toast('Failed to send note', 'error');
                        setNotes(prev => prev.filter(n => n.ts !== pendingTs));
                        if (pendingNoteTsRef.current === pendingTs) pendingNoteTsRef.current = null;
                        return;
                    }
                    const data = await res.json().catch(() => {});
                    if (data && data.warning) setStorageWarning(true);

                    // 鏡像端沒有 master 的 newNote SSE；回退為重新載入，避免 pending note 卡住
                    if (pendingNoteTsRef.current === pendingTs) {
                        pendingNoteTsRef.current = null;
                        if (notesRef.current.some(n => n.ts === pendingTs)) {
                            setNotes(prev => prev.filter(n => n.ts !== pendingTs));
                            reloadActiveNotesRef.current?.(currentTab, false);
                        }
                    }

                    shouldAutoScrollRef.current = true;
                    setTimeout(() => inputRef.current?.focus(), 50);
                } catch (e) {
                    sm(currentM);
                    try { localStorage.setItem(CACHE_INPUT_TEXT, currentM); } catch {}
                    HFS.toast('Failed to send note', 'error');
                    setNotes(prev => prev.filter(n => n.ts !== pendingTs));
                    if (pendingNoteTsRef.current === pendingTs) pendingNoteTsRef.current = null;
                } finally {
                    setSending(false);
                    setTimeout(() => {
                        if (pendingNoteTsRef.current === pendingTs) {
                            setNotes(prev => prev.filter(n => n.ts !== pendingTs));
                            pendingNoteTsRef.current = null;
                        }
                    }, 8000);
                }
            };
            doSend();
        }, [sanitizeText, editingNoteTs, sending]);

        const scrollToNoteByTs = useCallback((targetTs, attempts = 20) => {
            if (!targetTs) return;
            const container = listRef.current;
            if (!container) return;

            const selector = `[data-note-ts="${CSS.escape(targetTs)}"]`;
            const itemEl = container.querySelector(selector);

            if (!itemEl) {
                if (attempts <= 0) return;
                setTimeout(() => scrollToNoteByTs(targetTs, attempts - 1), 80);
                return;
            }

            const anchorEl =
                itemEl.querySelector('.note-ts') ||
                itemEl.querySelector('.note-footer-ts') ||
                itemEl;

            if (!anchorEl || !anchorEl.isConnected) {
                if (attempts <= 0) return;
                setTimeout(() => scrollToNoteByTs(targetTs, attempts - 1), 80);
                return;
            }

            anchorEl.scrollIntoView({ block: 'center', behavior: 'smooth' });

            let correctionCount = 0;
            const MAX_CORRECTIONS = 3;
            const recheck = () => {
                correctionCount++;
                if (correctionCount > MAX_CORRECTIONS) return;
                const el = listRef.current?.querySelector(selector);
                if (!el) return;
                const a =
                    el.querySelector('.note-ts') ||
                    el.querySelector('.note-footer-ts') ||
                    el;
                if (!a || !a.isConnected) return;

                const c = listRef.current;
                if (!c) return;
                const rect = a.getBoundingClientRect();
                const cRect = c.getBoundingClientRect();
                const outside =
                    rect.top < cRect.top + 20 ||
                    rect.bottom > cRect.bottom - 20;

                if (outside) {
                    a.scrollIntoView({ block: 'center', behavior: 'auto' });
                }
                setTimeout(recheck, 400);
            };
            setTimeout(recheck, 400);
        }, []);

        const handleEdit = useCallback((ts, newText) => {
            const doEdit = async () => {
                const previousNote = notesRef.current.find(n => n.ts === ts) || null;
                try {
                    const sanitizedText = sanitizeText(newText);
                    if (!sanitizedText) return;

                    shouldAutoScrollRef.current = false;

                    // 先即時顯示使用者確認後的內容；後端完成外部媒體本地化後再由 SSE 更新
                    setNotes(prev => prev.map(n => n.ts === ts ? {
                        ...n,
                        m: sanitizedText,
                        s: sanitizedText.substring(0, 200),
                        hasMore: sanitizedText.length > 200
                    } : n));

                    const currentTab = activeTabRef.current;
                    const res = await fetch('/~/api/notes/update', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ ts, tab: currentTab, m: sanitizedText })
                    });

                    if (!res.ok) {
                        HFS.toast('Failed to update note', 'error');
                        if (previousNote) {
                            setNotes(prev => prev.map(n => n.ts === ts ? previousNote : n));
                        }
                        return;
                    }

                } catch (e) {
                    HFS.toast('Failed to update note', 'error');
                    if (previousNote) {
                        setNotes(prev => prev.map(n => n.ts === ts ? previousNote : n));
                    }
                }
            };
            doEdit();
        }, [sanitizeText]);

        const handleRenameTs = useCallback(async (oldTs, newTs) => {
            const currentTab = activeTabRef.current;
            if (!currentTab) return null;
            try {
                const res = await fetch('/~/api/notes/rename-ts', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ tab: currentTab, oldTs, newTs })
                });
                if (!res.ok) {
                    HFS.toast('Failed to update timestamp', 'error');
                    return null;
                }
                const data = await res.json().catch(() => ({}));
                const finalTs = data.newTs || newTs;

                setEditingNoteTs(prev => (prev === oldTs ? finalTs : prev));

                setNotes(prev => prev.map(n => n.ts === oldTs ? { ...n, ts: finalTs, _rev: Date.now() } : n));

                HFS.toast('Timestamp updated', 'success');
                return finalTs;
            } catch {
                HFS.toast('Failed to update timestamp', 'error');
                return null;
            }
        }, []);

        const handleToggleStar = useCallback(async (ts) => {
            const previous = notesRef.current.find(n => n.ts === ts) || searchResults.find(n => n.ts === ts);
            if (previous) {
                setNotes(prev => prev.map(n => n.ts === ts ? { ...n, starred: !n.starred } : n));
                setSearchResults(prev => prev.map(n => n.ts === ts ? { ...n, starred: !n.starred } : n));
            }
            try {
                const res = await fetch('/~/api/notes/toggle-star', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ts, tab: activeTab })
                });
                if (!res.ok) throw new Error('HTTP ' + res.status);
            } catch (e) {
                if (previous) {
                    setNotes(prev => prev.map(n => n.ts === ts ? previous : n));
                    setSearchResults(prev => prev.map(n => n.ts === ts ? previous : n));
                } else {
                    reloadActiveNotesRef.current?.(activeTabRef.current, false);
                }
            }
        }, [activeTab, searchResults]);

        const handleToggleCollapse = useCallback(async (ts) => {
            shouldAutoScrollRef.current = false;
            const previous = notesRef.current.find(n => n.ts === ts) || searchResults.find(n => n.ts === ts);
            if (previous) {
                setNotes(prev => prev.map(n => n.ts === ts ? { ...n, collapsed: !n.collapsed } : n));
                setSearchResults(prev => prev.map(n => n.ts === ts ? { ...n, collapsed: !n.collapsed } : n));
            }
            try {
                const res = await fetch('/~/api/notes/toggle-collapse', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ts, tab: activeTab })
                });
                if (!res.ok) throw new Error('HTTP ' + res.status);
            } catch (e) {
                if (previous) {
                    setNotes(prev => prev.map(n => n.ts === ts ? previous : n));
                    setSearchResults(prev => prev.map(n => n.ts === ts ? previous : n));
                } else {
                    reloadActiveNotesRef.current?.(activeTabRef.current, false);
                }
            }
        }, [activeTab, searchResults]);

        const handleRenameStart = (tab) => {
            if (isGuest) return;
            setRenamingTab(tab);
            setRenameValue(tabNames[tab] || '');
            setShowSortButtons(true);
        };

        const handleRenameSave = async () => {
            if (!renamingTab) return;
            const newName = renameValue.trim();
            const currentDisplayName = tabNames[renamingTab] || renamingTab;
            if (newName !== currentDisplayName) {
                try {
                    await fetch('/~/api/notes/rename-tab', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ tab: renamingTab, newName: newName })
                    });
                } catch (e) {}
            }
            setRenamingTab(null);
            setShowSortButtons(false);
        };

        const handleRenameCancel = () => {
            setRenamingTab(null);
            setShowSortButtons(false);
        };

        const handleRenameKeyDown = (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                handleRenameSave();
            } else if (e.key === 'Escape') {
                handleRenameCancel();
            }
        };

        const handleSortBtnMouseDown = (e) => {
            e.preventDefault();
        };

        const handleCategoryClick = (cat) => {
            if (cat === '') {
                if (activeCategory !== '') {
                    setActiveCategory('');
                    try {
                        localStorage.setItem(CACHE_ACTIVE_CATEGORY, '');
                    } catch {}
                    if (tabs.length > 0) {
                        setActiveTab(tabs[0]);
                    }
                }
                return;
            }

            const newCategory = cat === activeCategory ? '' : cat;
            setActiveCategory(newCategory);
            try {
                localStorage.setItem(CACHE_ACTIVE_CATEGORY, newCategory);
            } catch {}

            const tabsInCategory = tabs.filter(tab => (categories[tab] || '') === newCategory);
            if (tabsInCategory.length > 0) {
                setActiveTab(tabsInCategory[0]);
            } else if (tabs.length > 0) {
                setActiveTab(tabs[0]);
            }
        };

        const handleCategoryDoubleClick = (cat) => {
            if (isGuest) return;
            if (cat === '') {
                setShowCategorySort(prev => !prev);
                if (showCategorySort) {
                    const order = categoryList.filter(c => c !== '');
                    fetch('/~/api/notes/update-category-order', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ order })
                    }).catch(() => {});
                    HFS.toast('Category sort order saved', 'success');
                } else {
                    HFS.toast('Double-click ◀ ▶ buttons to reorder categories', 'info');
                }
                return;
            }
            handleCategoryRenameStart(cat);
        };

        const handleCategoryRenameStart = (cat) => {
            if (isGuest || !cat) return;
            setRenamingCategory(cat);
            setRenameCategoryValue(categoryNames[cat] || cat);
            setTimeout(() => categoryRenameInputRef.current?.focus(), 50);
        };

        const handleCategoryRenameSave = async () => {
            if (!renamingCategory) return;
            const newName = renameCategoryValue.trim();

            if (newName === '') {
                setCategoryNames(prev => {
                    const updated = { ...prev };
                    delete updated[renamingCategory];
                    return updated;
                });
                try {
                    await fetch('/~/api/notes/update-category-name', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ oldCategory: renamingCategory, newCategory: renamingCategory })
                    });
                    HFS.toast(`Category name reset to "${renamingCategory}"`, 'info');
                } catch (e) {}
                setRenamingCategory(null);
                setRenameCategoryValue('');
                return;
            }

            if (newName !== (categoryNames[renamingCategory] || renamingCategory)) {
                try {
                    const res = await fetch('/~/api/notes/update-category-name', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ oldCategory: renamingCategory, newCategory: newName })
                    });
                    if (res.ok) {
                        setCategoryNames(prev => {
                            const updated = { ...prev };
                            updated[renamingCategory] = newName;
                            return updated;
                        });
                        HFS.toast(`Category renamed to "${newName}"`, 'success');
                    } else {
                        HFS.toast('Failed to rename category', 'error');
                    }
                } catch (e) {
                    HFS.toast('Failed to rename category', 'error');
                }
            }
            setRenamingCategory(null);
            setRenameCategoryValue('');
        };

        const handleCategoryRenameCancel = () => {
            setRenamingCategory(null);
            setRenameCategoryValue('');
        };

        const handleCategoryRenameKeyDown = (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                handleCategoryRenameSave();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                setRenamingCategory(null);
                setRenameCategoryValue('');
            }
        };

        const moveCategory = async (cat, direction) => {
            if (isGuest || !cat) return;
            const idx = categoryList.indexOf(cat);
            if (idx === -1) return;
            const target = direction === 'left' ? idx - 1 : idx + 1;
            if (target < 1 || target >= categoryList.length) return;

            const newOrder = [...categoryList.filter(c => c !== '')];
            const catIdx = newOrder.indexOf(cat);
            if (catIdx > -1) {
                newOrder.splice(catIdx, 1);
                newOrder.splice(target - 1, 0, cat);
            }
            setCategoryOrder(newOrder);
            try {
                localStorage.setItem(CACHE_CATEGORY_ORDER, JSON.stringify(newOrder));
            } catch {}

            try {
                await fetch('/~/api/notes/update-category-order', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ order: newOrder })
                });
            } catch (e) {}
        };

        const loadTabs = useCallback(() => {
            fetch('/~/api/notes/tabs')
                .then(r => r.json())
                .then(data => {
                    const tabsList = data.tabs || [];
                    setTabs(tabsList);
                    setTabCounts(data.counts || {});
                    setStorageWarning(data.warning || false);
                    setTabNames(data.tabNames || {});
                    setCategories(data.categories || {});
                    setCategoryNames(data.categoryNames || {});
                    setCategoryTabOrders(data.categoryTabOrders || {});

                    const categoryOrderFromServer = data.categoryOrder || [];
                    if (categoryOrderFromServer.length > 0) {
                        setCategoryOrder(categoryOrderFromServer);
                        try {
                            localStorage.setItem(CACHE_CATEGORY_ORDER, JSON.stringify(categoryOrderFromServer));
                        } catch {}
                    }

                    const currentTab = activeTabRef.current;
                    const currentCategory = activeCategory;

                    if (currentTab && tabsList.includes(currentTab)) {
                        const tabCategory = (data.categories || {})[currentTab] || '';
                        if (!currentCategory || tabCategory === currentCategory || currentCategory === '') {
                            setActiveTab(currentTab);
                            try {
                                localStorage.setItem(CACHE_ACTIVE_TAB, currentTab);
                            } catch {}
                            return;
                        }
                    }

                    const cachedTab = localStorage.getItem(CACHE_ACTIVE_TAB);
                    const cachedCategory = localStorage.getItem(CACHE_ACTIVE_CATEGORY) || '';

                    if (cachedCategory) {
                        const tabsInCategory = tabsList.filter(tab => (data.categories || {})[tab] === cachedCategory);
                        if (tabsInCategory.length > 0) {
                            if (cachedTab && tabsInCategory.includes(cachedTab)) {
                                setActiveTab(cachedTab);
                            } else {
                                setActiveTab(tabsInCategory[0]);
                            }
                            setActiveCategory(cachedCategory);
                            return;
                        }
                    }

                    if (tabsList.length > 0) {
                        setActiveTab(tabsList[0]);
                    }

                    if (data.isGuest !== undefined && !currentSnapUser) {
                        isGuest = data.isGuest;
                    }
                })
                .catch(e => {});
        }, [activeCategory]);

        const loadNotes = useCallback(async (tab, append = false) => {
            if (!tab) return;

            if (loadNotesAbortControllerRef.current) {
                loadNotesAbortControllerRef.current.abort();
            }

            const controller = new AbortController();
            loadNotesAbortControllerRef.current = controller;

            let offset = 0;
            if (append) {
                offset = currentOffsetRef.current;
            }

            const isFullscreenTab = isFullscreen && tab !== activeTab;

            try {
                const res = await fetch(`/~/api/notes/list?tab=${encodeURIComponent(tab)}&offset=${offset}&limit=${PAGE_SIZE}&summary=1`, {
                    signal: controller.signal
                });
                const data = await res.json();

                const rawNotes = data.notes || {};
                const sortedKeys = Object.keys(rawNotes).sort();
                const notesWithTab = sortedKeys.map(ts => ({ ...rawNotes[ts], ts, _tab: tab }));

                const newThumbMap = data.thumbMap || {};
                const newFileNames = data.fileNames || {};
                const newThumbFormat = data.thumbFormat || 'jpg';

                const returnedCount = sortedKeys.length;
                let newHasMore = false;
                if (data.hasMore !== undefined) {
                    newHasMore = data.hasMore;
                } else {
                    newHasMore = returnedCount >= PAGE_SIZE;
                }
                if (returnedCount === 0) {
                    newHasMore = false;
                }

                if (append) {
                    if (isFullscreenTab) {
                        setOtherTabData(prev => {
                            const existingTs = new Set((prev[tab]?.notes || []).map(n => n.ts));
                            const newNotes = notesWithTab.filter(n => !existingTs.has(n.ts));
                            const newOffset = (prev[tab]?.offset || 0) + notesWithTab.length;
                            return {
                                ...prev,
                                [tab]: {
                                    ...prev[tab],
                                    notes: [...newNotes, ...(prev[tab]?.notes || [])],
                                    offset: newOffset,
                                    hasMore: newHasMore,
                                    thumbMap: { ...prev[tab]?.thumbMap, ...newThumbMap },
                                    fileNames: { ...prev[tab]?.fileNames, ...newFileNames },
                                    thumbFormat: newThumbFormat
                                }
                            };
                        });
                        setFullscreenLoadState(prev => ({
                            ...prev,
                            [tab]: {
                                offset: (prev[tab]?.offset || 0) + notesWithTab.length,
                                hasMore: newHasMore,
                                loading: false
                            }
                        }));
                    } else {
                        setNotes(prev => {
                            const existingTs = new Set(prev.map(n => n.ts));
                            const newNotes = notesWithTab.filter(n => !existingTs.has(n.ts));
                            const combined = [...newNotes, ...prev];
                            tabCacheRef.current[tab] = {
                                notes: combined,
                                thumbMap: { ...thumbMap, ...newThumbMap },
                                attNames: { ...attNames, ...newFileNames },
                                hasMore: newHasMore,
                                offset: offset + notesWithTab.length,
                                timestamp: Date.now(),
                                thumbFormat: newThumbFormat
                            };
                            return combined;
                        });
                        setThumbMap(prev => ({ ...prev, ...newThumbMap }));
                        setAttNames(prev => ({ ...prev, ...newFileNames }));
                    }
                } else {
                    if (isFullscreenTab) {
                        setOtherTabData(prev => ({
                            ...prev,
                            [tab]: {
                                notes: notesWithTab,
                                offset: notesWithTab.length,
                                hasMore: newHasMore,
                                thumbMap: newThumbMap,
                                fileNames: newFileNames,
                                thumbFormat: newThumbFormat
                            }
                        }));
                        setFullscreenLoadState(prev => ({
                            ...prev,
                            [tab]: {
                                offset: notesWithTab.length,
                                hasMore: newHasMore,
                                loading: false
                            }
                        }));
                    } else {
                        setNotes(notesWithTab);
                        setThumbMap(newThumbMap);
                        setAttNames(newFileNames);
                        tabCacheRef.current[tab] = {
                            notes: notesWithTab,
                            thumbMap: newThumbMap,
                            attNames: newFileNames,
                            hasMore: newHasMore,
                            offset: notesWithTab.length,
                            timestamp: Date.now(),
                            thumbFormat: newThumbFormat
                        };
                    }
                }

                setThumbFormat(newThumbFormat);

                if (!isFullscreenTab) {
                    setHasMore(newHasMore);
                    setCurrentOffset(offset + notesWithTab.length);
                }

                return newHasMore;
            } catch (e) {
                if (e.name === 'AbortError') {}
            } finally {
                if (loadNotesAbortControllerRef.current === controller) {
                    loadNotesAbortControllerRef.current = null;
                }
            }
        }, [thumbMap, attNames, isFullscreen, activeTab]);
        reloadActiveNotesRef.current = loadNotes;

        const searchAllNotes = useCallback(async (tab, searchTerm) => {
            if (!tab || !searchTerm || isSearchingAll) return;

            setSearchResults([]);
            setSearchLoadedAll(false);
            setSearchProgress(0);
            setIsSearchingAll(true);

            let offset = 0;
            let hasMore = true;
            let totalLoaded = 0;
            let matchedNotes = [];

            const escaped = searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const regex = new RegExp(escaped, 'gi');

            try {
                while (hasMore && !loadNotesAbortControllerRef.current?.signal?.aborted) {
                    const res = await fetch(`/~/api/notes/list?tab=${encodeURIComponent(tab)}&offset=${offset}&limit=${PAGE_SIZE}&summary=1`);
                    const data = await res.json();

                    const rawNotes = data.notes || {};
                    const sortedKeys = Object.keys(rawNotes).sort();
                    const notesWithTab = sortedKeys.map(ts => ({ ...rawNotes[ts], ts, _tab: tab }));

                    for (const note of notesWithTab) {
                        const text = note.m || note.s || '';
                        if (text && regex.test(text)) {
                            regex.lastIndex = 0;
                            matchedNotes.push(note);
                        }
                    }

                    totalLoaded += notesWithTab.length;
                    setSearchProgress(totalLoaded);
                    setSearchResults([...matchedNotes]);

                    const returnedCount = sortedKeys.length;
                    if (data.hasMore !== undefined) {
                        hasMore = data.hasMore;
                    } else {
                        hasMore = returnedCount >= PAGE_SIZE;
                    }
                    if (returnedCount === 0) {
                        hasMore = false;
                    }

                    offset += notesWithTab.length;
                    await new Promise(resolve => setTimeout(resolve, 50));
                }
            } catch (e) {
                if (e.name === 'AbortError') {}
            } finally {
                setIsSearchingAll(false);
                setSearchLoadedAll(true);
            }
        }, [isSearchingAll]);

        const loadOtherTabNotes = useCallback(async (tab) => {
            if (!tab) return;
            try {
                const res = await fetch(`/~/api/notes/list?tab=${encodeURIComponent(tab)}&offset=0&limit=${PAGE_SIZE}&summary=1`);
                const data = await res.json();
                const rawNotes = data.notes || {};
                const sortedKeys = Object.keys(rawNotes).sort();
                const notesWithTab = sortedKeys.map(ts => ({ ...rawNotes[ts], ts, _tab: tab }));

                const returnedCount = notesWithTab.length;
                let hasMoreData = false;
                if (data.hasMore !== undefined) {
                    hasMoreData = data.hasMore;
                } else {
                    hasMoreData = returnedCount >= PAGE_SIZE;
                }
                if (returnedCount === 0) {
                    hasMoreData = false;
                }

                setOtherTabData(prev => ({
                    ...prev,
                    [tab]: {
                        notes: notesWithTab,
                        offset: notesWithTab.length,
                        hasMore: hasMoreData,
                        thumbMap: data.thumbMap || {},
                        fileNames: data.fileNames || {},
                        thumbFormat: data.thumbFormat || 'jpg'
                    }
                }));
                setFullscreenLoadState(prev => ({
                    ...prev,
                    [tab]: {
                        offset: notesWithTab.length,
                        hasMore: hasMoreData,
                        loading: false
                    }
                }));
            } catch (e) {}
        }, []);

        const getFullscreenColumns = useCallback(() => {
            if (!isFullscreen || isMobile) return [];

            let tabsInCategory;
            if (!activeCategory) {
                tabsInCategory = tabs;
            } else if (activeCategory === '') {
                tabsInCategory = tabs;
            } else {
                tabsInCategory = tabs.filter(tab => (categories[tab] || '') === activeCategory);
            }

            if (tabsInCategory.length === 0) {
                tabsInCategory = tabs;
            }

            const activeIdx = tabsInCategory.indexOf(activeTab);
            if (activeIdx === -1) {
                return tabsInCategory.slice(0, 3);
            }

            const result = [];
            for (let i = 0; i < 3; i++) {
                const idx = (activeIdx + i) % tabsInCategory.length;
                result.push(tabsInCategory[idx]);
            }
            return result;
        }, [isFullscreen, isMobile, tabs, activeTab, activeCategory, categories]);

        const fullscreenColumns = useMemo(() => {
            return getFullscreenColumns();
        }, [getFullscreenColumns]);

        useEffect(() => {
            if (isFullscreen && !isMobile) {
                const tabsToLoad = filteredTabs.filter(tab => tab !== activeTab);
                tabsToLoad.forEach(tab => {
                    loadOtherTabNotes(tab);
                    setFullscreenLoadState(prev => ({
                        ...prev,
                        [tab]: {
                            offset: 0,
                            hasMore: false,
                            loading: false
                        }
                    }));
                });
            }
        }, [isFullscreen, filteredTabs, activeTab, isMobile, loadOtherTabNotes]);

        useEffect(() => {
            if (!isFullscreen || isMobile) return;

            const timer = setTimeout(() => {
                const container = document.querySelector('.note-fullscreen-column-active .note-items.note-items-fullscreen');
                if (container) {
                    container.scrollTop = container.scrollHeight;
                }
            }, 50);

            return () => clearTimeout(timer);
        }, [notes, isFullscreen, isMobile]);

        const doLoadMore = useCallback(() => {
            if (isLoadingMoreRef.current || !hasMoreRef.current || searchTerm) return;

            shouldAutoScrollRef.current = false;

            const el = listRef.current;
            isLoadingMoreRef.current = true;
            setLoadingMore(true);
            if (el) {
                scrollRestoreRef.current = el.scrollHeight;
            }

            loadNotes(activeTabRef.current, true).finally(() => {
                setLoadingMore(false);
                isLoadingMoreRef.current = false;

                requestAnimationFrame(() => {
                    if (listRef.current) {
                        const newScrollHeight = listRef.current.scrollHeight;
                        const heightDiff = newScrollHeight - scrollRestoreRef.current;
                        listRef.current.scrollTop = heightDiff;

                        if (hasMoreRef.current && listRef.current.scrollHeight <= listRef.current.clientHeight + 200) {
                            setTimeout(() => doLoadMore(), 300);
                        }
                    }
                });
            });
        }, [searchTerm, loadNotes]);

        const loadMoreFullscreenTab = useCallback(async (tab) => {
            if (!isFullscreenRef.current) return;
            if (tab === activeTabRef.current) {
                if (!isLoadingMoreRef.current && hasMoreRef.current && !searchTerm) {
                    doLoadMore();
                }
                return;
            }

            const currentData = otherTabData[tab];
            if (!currentData) return;

            if (fullscreenLoadState[tab]?.loading) return;
            if (fullscreenLoadState[tab]?.hasMore === false) return;

            const hasMoreData = fullscreenLoadState[tab]?.hasMore !== undefined ?
                fullscreenLoadState[tab].hasMore :
                currentData.hasMore;
            if (!hasMoreData) return;

            setFullscreenLoadState(prev => ({
                ...prev,
                [tab]: { ...prev[tab], loading: true }
            }));

            try {
                const offset = currentData.offset || 0;
                const res = await fetch(`/~/api/notes/list?tab=${encodeURIComponent(tab)}&offset=${offset}&limit=${PAGE_SIZE}&summary=1`);
                const data = await res.json();

                const rawNotes = data.notes || {};
                const sortedKeys = Object.keys(rawNotes).sort();
                const returnedCount = sortedKeys.length;

                if (returnedCount === 0) {
                    setFullscreenLoadState(prev => ({
                        ...prev,
                        [tab]: { ...prev[tab], hasMore: false, loading: false }
                    }));
                    return;
                }

                let newHasMore = false;
                if (data.hasMore !== undefined) {
                    newHasMore = data.hasMore;
                } else {
                    newHasMore = returnedCount >= PAGE_SIZE;
                }

                const notesWithTab = sortedKeys.map(ts => ({ ...rawNotes[ts], ts, _tab: tab }));
                const newThumbMap = data.thumbMap || {};
                const newFileNames = data.fileNames || {};
                const newThumbFormat = data.thumbFormat || 'jpg';

                setOtherTabData(prev => {
                    const existingTs = new Set((prev[tab]?.notes || []).map(n => n.ts));
                    const newNotes = notesWithTab.filter(n => !existingTs.has(n.ts));
                    const newOffset = (prev[tab]?.offset || 0) + notesWithTab.length;
                    return {
                        ...prev,
                        [tab]: {
                            ...prev[tab],
                            notes: [...newNotes, ...(prev[tab]?.notes || [])],
                            offset: newOffset,
                            hasMore: newHasMore,
                            thumbMap: { ...prev[tab]?.thumbMap, ...newThumbMap },
                            fileNames: { ...prev[tab]?.fileNames, ...newFileNames },
                            thumbFormat: newThumbFormat
                        }
                    };
                });

                setFullscreenLoadState(prev => {
                    const newOffset = (prev[tab]?.offset || 0) + notesWithTab.length;
                    return {
                        ...prev,
                        [tab]: {
                            offset: newOffset,
                            hasMore: newHasMore,
                            loading: false
                        }
                    };
                });

                setThumbFormat(newThumbFormat);
            } catch (e) {
                setFullscreenLoadState(prev => ({
                    ...prev,
                    [tab]: { ...prev[tab], loading: false }
                }));
            }
        }, [otherTabData, fullscreenLoadState, activeTabRef, isFullscreenRef, searchTerm, doLoadMore]);

        const setupSentinelObserver = useCallback(() => {
            if (observerRef.current) {
                observerRef.current.disconnect();
                observerRef.current = null;
            }

            const el = listRef.current;
            const sentinel = sentinelRef.current;
            if (!el || !sentinel || !hasMore || searchTerm) return;

            observerRef.current = new IntersectionObserver((entries) => {
                if (entries[0].isIntersecting && hasMoreRef.current && !isLoadingMoreRef.current && !searchTerm) {
                    doLoadMore();
                }
            }, {
                root: el,
                rootMargin: '300px 0px 0px 0px',
                threshold: 0
            });

            observerRef.current.observe(sentinel);
        }, [hasMore, searchTerm, doLoadMore]);

        useEffect(() => {
            setupSentinelObserver();
            return () => {
                if (observerRef.current) {
                    observerRef.current.disconnect();
                    observerRef.current = null;
                }
            };
        }, [setupSentinelObserver]);

        useEffect(() => {
            loadTabs();

            return () => {
                if (esRef.current) {
                    esRef.current.then?.(v => v?.close?.()).catch?.(() => {});
                    esRef.current = null;
                }
                if (observerRef.current) {
                    observerRef.current.disconnect();
                    observerRef.current = null;
                }
                if (loadNotesAbortControllerRef.current) {
                    loadNotesAbortControllerRef.current.abort();
                    loadNotesAbortControllerRef.current = null;
                }
            };
        }, []);

        useEffect(() => {
            if (!listRef.current) return;
            if (!shouldAutoScrollRef.current) return;

            const container = listRef.current;
            const images = container.querySelectorAll('img');

            if (images.length === 0) {
                requestAnimationFrame(() => {
                    container.scrollTop = container.scrollHeight;
                });
                return;
            }

            const imageLoadPromises = Array.from(images).map(img => {
                if (img.complete) {
                    return Promise.resolve();
                }
                return new Promise(resolve => {
                    img.addEventListener('load', resolve, { once: true });
                    img.addEventListener('error', resolve, { once: true });
                });
            });

            const timeoutPromise = new Promise(resolve => setTimeout(resolve, 5000));

            Promise.race([
                Promise.all(imageLoadPromises),
                timeoutPromise
            ]).then(() => {
                requestAnimationFrame(() => {
                    if (container && shouldAutoScrollRef.current) {
                        container.scrollTop = container.scrollHeight;
                    }
                });
            });
        }, [notes]);

        const displayNotes = useMemo(() => {
            if (searchTerm.trim()) {
                let notesToShow = searchResults;
                if (starFilterActive) {
                    notesToShow = notesToShow.filter(n => n.starred);
                }
                return notesToShow;
            }
            return starFilterActive ? notes.filter(n => n.starred) : notes;
        }, [notes, starFilterActive, searchTerm, searchResults]);

        const fullscreenActiveNotes = useMemo(() => {
            return fullscreenStarFilter ? notes.filter(n => n.starred) : notes;
        }, [notes, fullscreenStarFilter]);

        const { filteredNotes, totalMatches, noteMatchMap } = useMemo(() => {
            if (!searchTerm) return { filteredNotes: displayNotes, totalMatches: 0, noteMatchMap: new Map() };

            const escaped = searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const regex = new RegExp(escaped, 'gi');
            const filtered = [];
            const matchMap = new Map();
            let total = 0;

            const notesToSearch = searchTerm.trim() ? searchResults : displayNotes;

            for (const note of notesToSearch) {
                const text = note.m || note.s || '';
                if (!text) continue;
                regex.lastIndex = 0;
                const matches = (text.match(regex) || []).length;
                if (matches > 0) {
                    filtered.push(note);
                    matchMap.set(note, matches);
                    total += matches;
                }
            }

            return { filteredNotes: filtered, totalMatches: total, noteMatchMap: matchMap };
        }, [displayNotes, searchTerm, searchResults]);

        useEffect(() => {
            setVisibleItems(new Set());

            if (revealTimerRef.current) {
                clearTimeout(revealTimerRef.current);
                revealTimerRef.current = null;
            }

            const notesList = filteredNotes;
            if (notesList.length === 0) return;

            if (listRef.current) {
                listRef.current.classList.add('no-transition');
            }

            requestAnimationFrame(() => {
                let index = 0;
                const revealNext = () => {
                    if (index >= notesList.length) {
                        if (listRef.current) {
                            listRef.current.classList.remove('no-transition');
                        }
                        if (listRef.current && shouldAutoScrollRef.current) {
                            listRef.current.scrollTop = listRef.current.scrollHeight;
                        }
                        return;
                    }

                    setVisibleItems(prev => {
                        const newSet = new Set(prev);
                        const note = notesList[index];
                        if (note && note.ts) {
                            newSet.add(note.ts);
                        }
                        return newSet;
                    });

                    index++;
                    revealTimerRef.current = setTimeout(revealNext, 60);
                };

                revealTimerRef.current = setTimeout(revealNext, 30);
            });

            return () => {
                if (revealTimerRef.current) {
                    clearTimeout(revealTimerRef.current);
                    revealTimerRef.current = null;
                }
            };
        }, [filteredNotes]);

        useEffect(() => {
            setCurrentMatch(0);
        }, [searchTerm]);

        useEffect(() => {
            if (activeMatchRef.current) {
                activeMatchRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        }, [currentMatch, filteredNotes]);

        const getMatchLocation = useCallback((matchIdx) => {
            if (!searchTerm || filteredNotes.length === 0) return null;
            let remaining = matchIdx;
            for (const note of filteredNotes) {
                const count = noteMatchMap.get(note) || 0;
                if (remaining < count) {
                    return { note, matchIndex: remaining };
                }
                remaining -= count;
            }
            return null;
        }, [searchTerm, filteredNotes, noteMatchMap]);

        const getActiveMatchesForNote = useCallback((note) => {
            if (!searchTerm) return null;
            const loc = getMatchLocation(currentMatch);
            if (loc && loc.note === note) {
                return [loc.matchIndex];
            }
            return [];
        }, [searchTerm, currentMatch, getMatchLocation]);

        const goToPrevMatch = () => {
            setCurrentMatch(prev => prev <= 0 ? totalMatches - 1 : prev - 1);
        };

        const goToNextMatch = () => {
            setCurrentMatch(prev => prev >= totalMatches - 1 ? 0 : prev + 1);
        };

        const handleDelete = async (ts) => {
            const confirmed = await HFS.dialogLib.confirmDialog(
                'Delete Note',
                'Are you sure you want to delete this note? Any attached images, videos, and files will also be removed.'
            );
            if (!confirmed) return;

            setNotes(prev => prev.filter(n => n.ts !== ts));
            setSearchResults(prev => prev.filter(n => n.ts !== ts));
            const cached = tabCacheRef.current[activeTab];
            if (cached && Array.isArray(cached.notes)) {
                cached.notes = cached.notes.filter(n => n.ts !== ts);
            }

            try {
                const res = await fetch('/~/api/notes/delete', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ts, tab: activeTab })
                });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                loadTabs();
            } catch (e) {
                reloadActiveNotesRef.current?.(activeTabRef.current, false);
            }
        };

        const moveTab = (tab, direction) => {
            if (isGuest) { HFS.toast('Please login to manage tabs', 'info'); return; }

            // 在單一分類檢視時，排序只影響該分類內部；All 檢視才調整全域順序
            if (activeCategory) {
                const idx = filteredTabs.indexOf(tab);
                if (idx === -1) return;
                const target = direction === 'left' ? idx - 1 : idx + 1;
                if (target < 0 || target >= filteredTabs.length) return;
                const names = [...filteredTabs];
                [names[idx], names[target]] = [names[target], names[idx]];
                setCategoryTabOrders(prev => ({ ...prev, [activeCategory]: names }));
                fetch('/~/api/notes/reorder-category-tabs', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ category: activeCategory, order: names })
                }).catch(e => {});
                return;
            }

            const idx = filteredTabs.indexOf(tab);
            if (idx === -1) return;

            const target = direction === 'left' ? idx - 1 : idx + 1;
            if (target < 0 || target >= filteredTabs.length) return;

            const newTabs = [...tabs];
            const currentIdx = tabs.indexOf(tab);
            const targetTab = filteredTabs[target];
            const targetIdx = tabs.indexOf(targetTab);
            [newTabs[currentIdx], newTabs[targetIdx]] = [newTabs[targetIdx], newTabs[currentIdx]];
            setTabs(newTabs);

            fetch('/~/api/notes/reorder-tabs', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tabs: newTabs })
            }).catch(e => {});
        };

        const increaseFont = () => {
            setFontSize(prev => Math.min(prev + 2, 24));
        };

        const resetFont = () => {
            setFontSize(14);
        };

        const handleTabClick = (tab) => {
            if (isFullscreen) {
                if (tab === activeTab) {
                    setFullscreenStarFilter(prev => !prev);
                } else {
                    setActiveTab(tab);
                    setFullscreenStarFilter(false);
                    try {
                        localStorage.setItem(CACHE_ACTIVE_TAB, tab);
                    } catch {}
                    setTimeout(() => {
                        const container = document.querySelector('.note-fullscreen-column-active .note-items.note-items-fullscreen');
                        if (container) {
                            container.scrollTop = container.scrollHeight;
                        }
                    }, 150);
                }
                return;
            }

            if (tab === activeTab) {
                if (isGuest) {
                    setStarFilterActive(prev => !prev);
                    return;
                }

                const now = Date.now();
                const lastClickTime = tabClickTimerRef.current[tab] || 0;
                const currentCount = tabClickCountRef.current[tab] || 0;

                if (tabClickTimerRef.current[`timeout_${tab}`]) {
                    clearTimeout(tabClickTimerRef.current[`timeout_${tab}`]);
                }

                if (now - lastClickTime < 400) {
                    const newCount = currentCount + 1;
                    tabClickCountRef.current[tab] = newCount;
                    setTabClickCount(prev => ({ ...prev, [tab]: newCount }));

                    if (newCount >= 2) {
                        tabClickCountRef.current[tab] = 0;
                        setTabClickCount(prev => ({ ...prev, [tab]: 0 }));
                        tabClickTimerRef.current[tab] = 0;
                        handleRenameStart(tab);
                        return;
                    }
                } else {
                    tabClickCountRef.current[tab] = 0;
                    setTabClickCount(prev => ({ ...prev, [tab]: 0 }));
                }

                tabClickTimerRef.current[tab] = now;

                tabClickTimerRef.current[`timeout_${tab}`] = setTimeout(() => {
                    if (tabClickCountRef.current[tab] < 2) {
                        setStarFilterActive(prev => !prev);
                    }
                    tabClickCountRef.current[tab] = 0;
                    setTabClickCount(prev => ({ ...prev, [tab]: 0 }));
                }, 600);

            } else {
                setActiveTab(tab);
                try {
                    localStorage.setItem(CACHE_ACTIVE_TAB, tab);
                } catch {}
            }
        };

        const handleEditingChange = useCallback((ts) => {
            setEditingNoteTs(ts);
            if (ts) {
                setSearchTerm('');
                setShowSearch(false);
                setSearchResults([]);
                setSearchLoadedAll(false);
                setSearchProgress(0);
                setIsSearchingAll(false);
                if (loadNotesAbortControllerRef.current) {
                    loadNotesAbortControllerRef.current.abort();
                    loadNotesAbortControllerRef.current = null;
                }
            } else if (pendingSyncReloadRef.current) {
                pendingSyncReloadRef.current = false;
                setTimeout(() => {
                    loadTabs();
                    reloadActiveNotesRef.current?.(activeTabRef.current, false);
                }, 0);
            }
        }, []);

        const dragOverlayContent = isGuest ? 'Please login to upload files' : 'Drop files to upload (multi-file supported)';

        const isEditingMode = !isFullscreen && editingNoteTs !== null;
        return h('div', {
            className: `note-panel ${isMobile ? 'note-mobile' : 'note-desktop'} ${isDragging ? 'note-dragging' : ''} ${isFullscreen ? 'note-fullscreen' : ''}`,
            style: { fontSize: fontSize + 'px', overscrollBehavior: 'contain' },
            ref: panelRef
        },
            isDragging && h('div', { className: 'note-drag-overlay' },
                h('div', { className: 'note-drag-overlay-content' }, dragOverlayContent)
            ),
            isFullscreen ? h('div', {
                className: 'note-panel-header',
                ref: headerRef
            },
                h('div', { className: 'note-header-left' },
                    h('span', {
                        className: 'note-panel-title',
                        onClick: toggleFullscreen,
                        title: 'Click to exit fullscreen'
                    }, 'Notes'),
                    h('span', { className: 'note-fullscreen-indicator' }, ' \u229E'),
                    fullscreenStarFilter && h('span', { className: 'note-star-filter-indicator' }, '\u2605')
                ),
                h('div', { className: 'note-fullscreen-categories' },
                    categoryList.map((cat, idx) => {
                        const isActive = activeCategory === cat;
                        const displayName = getCategoryDisplayName(cat);

                        if (renamingCategory === cat) {
                            return h('input', {
                                key: `rename-cat-${cat || 'all'}`,
                                ref: categoryRenameInputRef,
                                className: 'note-category-rename-input',
                                value: renameCategoryValue,
                                onChange: (e) => setRenameCategoryValue(e.target.value),
                                onKeyDown: handleCategoryRenameKeyDown,
                                onBlur: handleCategoryRenameSave,
                                placeholder: displayName || 'All'
                            });
                        }

                        return h('span', {
                            key: cat || 'all',
                            className: `note-category-tab ${isActive ? 'note-category-tab-active' : ''}`,
                            onClick: () => handleCategoryClick(cat),
                            onDoubleClick: () => handleCategoryDoubleClick(cat),
                            onMouseEnter: (e) => {
                                if (renamingCategory !== cat) {
                                    e.currentTarget.style.background = 'transparent';
                                }
                            },
                            onMouseLeave: (e) => {
                                if (renamingCategory !== cat && !isActive) {
                                    e.currentTarget.style.background = 'transparent';
                                }
                            },
                            title: cat ?
                                (isGuest ? '' : 'Double-click to rename') :
                                (isGuest ? 'Show all tabs' : 'Double-click to sort categories')
                        }, [
                            displayName,
                            !isGuest && cat !== '' && showCategorySort && h('span', {
                                onMouseDown: (e) => e.stopPropagation()
                            },
                                h('button', {
                                    className: 'note-category-sort-btn',
                                    onClick: (e) => {
                                        e.stopPropagation();
                                        moveCategory(cat, 'left');
                                    },
                                    disabled: idx <= 1,
                                    title: 'Move left'
                                }, '\u25C0'),
                                h('button', {
                                    className: 'note-category-sort-btn',
                                    onClick: (e) => {
                                        e.stopPropagation();
                                        moveCategory(cat, 'right');
                                    },
                                    disabled: idx >= categoryList.length - 1,
                                    title: 'Move right'
                                }, '\u25B6\uFE0E')
                            )
                        ]);
                    })
                ),
                h('div', { className: 'note-fullscreen-tabs' },
                    filteredTabs.length > 0 ?
                        filteredTabs.map((tab, i) =>
                            h('span', { key: tab, className: 'note-tab-wrapper' },
                                i > 0 && h('span', { className: 'note-tab-sep' }, '|'),
                                h('button', {
                                    className: `note-tab ${activeTab === tab ? 'note-tab-active' : ''} ${fullscreenStarFilter && activeTab === tab ? 'note-tab-star-mode' : ''}`,
                                    onClick: () => handleTabClick(tab),
                                    title: activeTab === tab ? (fullscreenStarFilter ? 'Click to exit star filter' : 'Click to filter starred') : 'Click to select tab'
                                }, getTabDisplayName(tab))
                            )
                        ) :
                        h('span', { className: 'note-empty-text' }, 'No tabs')
                ),
                h('div', { className: 'note-header-right' },
                    h('button', {
                        className: 'note-close-btn',
                        onClick: handleClose
                    }, '\u00D7')
                )
            ) :
            h('div', {
                className: 'note-panel-header',
                ref: headerRef
            },
                h('div', { className: 'note-header-left' },
                    h('span', {
                        className: 'note-panel-title',
                        onClick: toggleFullscreen,
                        title: isFullscreen ? 'Click to exit fullscreen' : (isMobile ? 'Fullscreen not available on mobile' : 'Click to enter fullscreen')
                    }, isGuest ? 'Notes (Guest)' : 'Notes'),
                    !isGuest && !isFullscreen && h('div', { className: 'note-font-btns-header' },
                        h('button', {
                            className: 'note-font-btn-header',
                            onClick: increaseFont,
                            title: 'Increase font size'
                        }, 'A+'),
                        h('button', {
                            className: 'note-font-btn-header',
                            onClick: resetFont,
                            title: 'Reset font size'
                        }, 'A')
                    ),
                    storageWarning && h('span', { className: 'note-warn-icon', title: 'Storage limit approaching' }, '\u26A0'),
                    !isFullscreen && h('div', { className: 'note-header-categories' },
                        categoryList.map((cat, idx) => {
                            const isActive = activeCategory === cat;
                            const displayName = getCategoryDisplayName(cat);

                            if (renamingCategory === cat) {
                                return h('input', {
                                    key: `rename-cat-${cat || 'all'}`,
                                    ref: categoryRenameInputRef,
                                    className: 'note-category-rename-input',
                                    value: renameCategoryValue,
                                    onChange: (e) => setRenameCategoryValue(e.target.value),
                                    onKeyDown: handleCategoryRenameKeyDown,
                                    onBlur: handleCategoryRenameSave,
                                    placeholder: displayName || 'All'
                                });
                            }

                            return h('span', {
                                key: cat || 'all',
                                className: `note-category-tab ${isActive ? 'note-category-tab-active' : ''}`,
                                onClick: () => handleCategoryClick(cat),
                                onDoubleClick: () => handleCategoryDoubleClick(cat),
                                onMouseEnter: (e) => {
                                    if (renamingCategory !== cat) {
                                        e.currentTarget.style.background = 'transparent';
                                    }
                                },
                                onMouseLeave: (e) => {
                                    if (renamingCategory !== cat && !isActive) {
                                        e.currentTarget.style.background = 'transparent';
                                    }
                                },
                                title: cat ?
                                    (isGuest ? '' : 'Double-click to rename') :
                                    (isGuest ? 'Show all tabs' : 'Double-click to sort categories')
                            }, [
                                displayName,
                                !isGuest && cat !== '' && showCategorySort && h('span', {
                                    onMouseDown: (e) => e.stopPropagation()
                                },
                                    h('button', {
                                        className: 'note-category-sort-btn',
                                        onClick: (e) => {
                                            e.stopPropagation();
                                            moveCategory(cat, 'left');
                                        },
                                        disabled: idx <= 1,
                                        title: 'Move left'
                                    }, '\u25C0'),
                                    h('button', {
                                        className: 'note-category-sort-btn',
                                        onClick: (e) => {
                                            e.stopPropagation();
                                            moveCategory(cat, 'right');
                                        },
                                        disabled: idx >= categoryList.length - 1,
                                        title: 'Move right'
                                    }, '\u25B6\uFE0E')
                                )
                            ]);
                        })
                    )
                ),
                h('div', { className: 'note-header-right' },
                    !isFullscreen && !isEditingMode && h('button', {
                        className: 'note-search-toggle',
                        onClick: () => {
                            setShowSearch(!showSearch);
                            if (showSearch) setSearchTerm('');
                            setTimeout(() => searchInputRef.current?.focus(), 50);
                        },
                        title: 'Search'
                    }, '\u24E2'),
                    !isFullscreen && searchTerm && h('span', { className: 'note-header-stats' },
                        `${filteredNotes.length} notes / ${totalMatches} matches`
                    ),
                    h('button', { className: 'note-close-btn', onClick: handleClose }, '\u00D7')
                )
            ),
            showSearch && !isFullscreen && !isEditingMode && h('div', { className: 'note-search-bar' },
                h('input', {
                    ref: searchInputRef,
                    value: searchTerm,
                    onChange: async (e) => {
                        const term = e.target.value;
                        setSearchTerm(term);

                        if (loadNotesAbortControllerRef.current) {
                            loadNotesAbortControllerRef.current.abort();
                            loadNotesAbortControllerRef.current = null;
                        }

                        if (term.trim()) {
                            setSearchResults([]);
                            setSearchLoadedAll(false);
                            setSearchProgress(0);
                            searchAllNotes(activeTabRef.current, term.trim());
                        } else {
                            setSearchResults([]);
                            setSearchLoadedAll(false);
                            setSearchProgress(0);
                            setIsSearchingAll(false);
                        }
                    },
                    placeholder: 'Search notes... (searches all history)',
                    className: 'note-search-input'
                }),
                searchTerm.trim() && h('div', { className: 'note-search-status' },
                    isSearchingAll && h('span', { className: 'note-search-progress' },
                        `\u231B Searching... scanned ${searchProgress} notes`
                    ),
                    !isSearchingAll && searchLoadedAll && h('span', { className: 'note-search-result-count' },
                        `Found ${searchResults.length} matches in ${searchProgress} notes`
                    ),
                    !isSearchingAll && !searchLoadedAll && searchResults.length > 0 && h('span', { className: 'note-search-result-count' },
                        `Found ${searchResults.length} matches`
                    )
                ),
                !isSearchingAll && searchLoadedAll && searchResults.length === 0 && searchTerm.trim() &&
                h('span', { className: 'note-search-no-result' }, 'No matches found'),
                isSearchingAll && h('button', {
                    className: 'note-search-cancel-btn',
                    onClick: () => {
                        if (loadNotesAbortControllerRef.current) {
                            loadNotesAbortControllerRef.current.abort();
                            loadNotesAbortControllerRef.current = null;
                        }
                        setIsSearchingAll(false);
                        setSearchLoadedAll(true);
                        if (searchResults.length === 0) {
                            setSearchTerm('');
                        }
                    },
                    title: 'Cancel search'
                }, '\u2715'),
                searchTerm.trim() && searchResults.length > 0 && h('span', { className: 'note-search-nav' },
                    h('button', {
                        className: 'note-search-nav-btn',
                        onClick: goToPrevMatch,
                        title: 'Previous'
                    }, '\u25B2'),
                    h('span', { className: 'note-search-nav-num' }, `${currentMatch + 1}/${totalMatches}`),
                    h('button', {
                        className: 'note-search-nav-btn',
                        onClick: goToNextMatch,
                        title: 'Next'
                    }, '\u25BC\uFE0E')
                )
            ),
            !isFullscreen && !isEditingMode && h('div', { className: 'note-tabs-container' },
                h('div', { className: 'note-tabs' },
                    filteredTabs.length > 0 ?
                        filteredTabs.map((tab, i) =>
                            h('span', { key: tab, className: 'note-tab-wrapper' },
                                i > 0 && h('span', { className: 'note-tab-sep' }, '|'),
                                renamingTab === tab ? h('input', {
                                    ref: renameInputRef,
                                    className: 'note-tab-rename-input',
                                    value: renameValue,
                                    onChange: (e) => setRenameValue(e.target.value),
                                    onKeyDown: handleRenameKeyDown,
                                    onBlur: handleRenameSave,
                                    placeholder: tab
                                }) : h('button', {
                                    className: `note-tab ${activeTab === tab ? 'note-tab-active' : ''} ${starFilterActive && activeTab === tab ? 'note-tab-star-mode' : ''}`,
                                    onClick: () => handleTabClick(tab),
                                    title: activeTab === tab ? (starFilterActive ? 'Click to exit star filter' : 'Click to filter starred') : (isGuest ? '' : 'Triple-click to rename')
                                }, getTabDisplayName(tab))
                            )
                        ) :
                        h('div', { className: 'note-empty-text' }, 'No tabs in this category')
                ),
                showSortButtons && filteredTabs.length > 0 && h('div', { className: 'note-tab-sort' },
                    h('button', {
                        className: 'note-sort-btn',
                        onMouseDown: handleSortBtnMouseDown,
                        onClick: () => moveTab(activeTab, 'left'),
                        disabled: filteredTabs.indexOf(activeTab) <= 0,
                        title: 'Move left'
                    }, '\u25C0'),
                    h('button', {
                        className: 'note-sort-btn',
                        onMouseDown: handleSortBtnMouseDown,
                        onClick: () => {
                            moveTab(activeTab, 'right');
                            setTimeout(() => {
                                const currentTab = activeTabRef.current;
                                handleRenameStart(currentTab);
                            }, 50);
                        },
                        disabled: filteredTabs.indexOf(activeTab) >= filteredTabs.length - 1,
                        title: 'Move right'
                    }, '\u25B6\uFE0E')
                )
            ),
            isFullscreen ?
                h('div', {
                    className: 'note-fullscreen-grid',
                    ref: fullscreenGridRef
                },
                    (isMobile ? [activeTab] : fullscreenColumns).map((tab, colIdx) => {
                        const isActive = tab === activeTab;
                        const tabData = isActive ?
                            { notes: fullscreenActiveNotes, thumbMap, fileNames: attNames, thumbFormat } :
                            (otherTabData[tab] || { notes: [], thumbMap: {}, fileNames: {}, thumbFormat: 'jpg' });

                        const loadState = fullscreenLoadState[tab] || { offset: 0, hasMore: false, loading: false };
                        const hasMoreData = isActive ? hasMore : (tabData.hasMore !== undefined ? tabData.hasMore : loadState.hasMore);
                        const isLoading = isActive ? loadingMore : (loadState.loading || false);

                        return h('div', {
                            className: `note-fullscreen-column ${isActive ? 'note-fullscreen-column-active' : ''}`,
                            key: tab
                        },
                            isMobile && h('div', { className: 'note-column-title' }, getTabDisplayName(tab)),
                            isActive && fullscreenStarFilter && h('div', { className: 'note-star-filter-banner' }, '\u2605 Showing starred notes only'),
                            h('div', {
                                className: 'note-items note-items-fullscreen',
                            },
                                hasMoreData && h('div', {
                                    className: `note-loading-indicator note-fullscreen-loading${isLoading ? ' is-loading' : ''}`,
                                    onClick: isLoading ? undefined : () => {
                                        if (isActive) {
                                            if (!isLoadingMoreRef.current && hasMoreRef.current && !searchTerm) {
                                                doLoadMore();
                                            }
                                        } else {
                                            loadMoreFullscreenTab(tab);
                                        }
                                    }
                                }, isLoading ? '\u25B2 Loading older notes...' : '\u25B2 Load older notes'),
                                tabData.notes.length > 0 ?
                                    tabData.notes.map((note, i) => h(NoteItem, {
                                        key: `${note.ts}:${note._rev || 0}`,
                                        note,
                                        onDelete: handleDelete,
                                        onEdit: handleEdit,
                                        onToggleStar: handleToggleStar,
                                        onToggleCollapse: handleToggleCollapse,
                                        searchTerm: '',
                                        activeMatches: null,
                                        noteRef: null,
                                        activeTab: tab,
                                        tabName: note._tab || tab,
                                        fontSize: fontSize - 1,
                                        thumbMap: tabData.thumbMap,
                                        attNames: tabData.fileNames,
                                        isFullscreenColumn: !isActive,
                                        thumbFormat: tabData.thumbFormat,
                                        onEditingChange: null,
                                        onPaste: handlePaste,
                                        onRenameTs: handleRenameTs,
                                        collapseSignal: collapseSignal
                                    })) :
                                    h('div', { className: 'note-empty' }, isActive ? 'No notes' : 'Loading...')
                            )
                        );
                    })
                ) :
                h('div', {
                    className: 'note-items',
                    ref: listRef,
                },
!isEditingMode && h('div', {
    ref: sentinelRef,
    className: `note-loading-indicator${loadingMore ? ' is-loading' : ''} note-load-more-clickable`,
    key: 'load-more-sentinel',
    style: {
        display: (hasMore && !searchTerm) ? 'flex' : 'none',
        cursor: loadingMore ? 'default' : 'pointer',
        minHeight: '20px',
        padding: '8px 10px'
    },
    onClick: loadingMore ? undefined : () => {
        if (!isLoadingMoreRef.current && hasMoreRef.current && !searchTerm) {
            doLoadMore();
        }
    },
    title: loadingMore ? '' : 'Click to load older notes',
}, loadingMore ? '\u25B2 Loading older notes...' : '\u25B2 Scroll or click to load more'),
                    !isEditingMode && starFilterActive && h('div', { className: 'note-star-filter-banner' }, '\u2605 Showing starred notes only'),
                    filteredNotes.length > 0 ?
                        filteredNotes.map((note, i) => {
                            if (isEditingMode && note.ts !== editingNoteTs) {
                                return null;
                            }
                            return h(NoteItem, {
                                key: `${note.ts}:${note._rev || 0}`,
                                note,
                                onDelete: handleDelete,
                                onEdit: handleEdit,
                                onToggleStar: handleToggleStar,
                                onToggleCollapse: handleToggleCollapse,
                                searchTerm,
                                activeMatches: getActiveMatchesForNote(note),
                                noteRef: activeMatchRef,
                                activeTab,
                                tabName: note._tab || activeTab,
                                fontSize,
                                thumbMap,
                                attNames,
                                isFullscreenColumn: false,
                                thumbFormat,
                                isVisible: visibleItems.has(note.ts) || note._pending === true,
                                onEditingChange: handleEditingChange,
                                isEditingThis: isEditingMode && note.ts === editingNoteTs,
                                onPaste: handlePaste,
                                onRenameTs: handleRenameTs,
                                collapseSignal: collapseSignal
                            });
                        }) :
                        h('div', { className: 'note-empty' }, searchTerm ? 'No matches found' : (starFilterActive ? 'No starred notes.' : 'No notes yet.'))
                ),
            !isEditingMode && h('div', { className: `note-input-form ${isFullscreen ? 'note-input-fullscreen' : ''}` },
                h('textarea', {
                    ref: inputRef,
                    value: m,
                    onChange(e) { sm(e.target.value) },
                    onPaste: handlePaste,
                    onKeyDown(e) {
                        if (e.key === 'Enter' && e.shiftKey) {
                            e.preventDefault();
                            handleSubmit();
                        }
                    },
                    onInput(e) {
                        e.target.style.height = 'auto';
                        e.target.style.height = Math.min(e.target.scrollHeight, 160) + 'px';
                    },
                    placeholder: isGuest ? 'Shift+Enter to send (Login to upload files)' : 'Shift+Enter send | Long press Send to upload | Drag & drop files',
                    className: 'note-input',
                    rows: 1
                }),
                h('button', {
                    className: 'note-send-btn',
                    onClick: handleSubmit,
                    type: 'button',
                    ref: sendBtnRef,
                    disabled: sending,
                    title: isGuest ? 'Send' : 'Send (long press to upload files)'
                }, sending ? '...' : 'Send')
            ),
            isEditingMode && h('div', {
                className: 'note-editing-mode-banner'
            }, '\u270F\uFE0F Editing note... Press ESC to cancel, Shift+Enter to save'),

            // ===== [新增] 側邊欄左緣拖拽調寬手柄（僅橫屏非全屏桌面）=====
            (!isMobile && !isFullscreen) && h('div', {
                className: 'note-panel-resizer',
                role: 'separator',
                'aria-orientation': 'vertical',
                onPointerDown: handlePanelResizeStart,
                onPointerMove: handlePanelResizeMove,
                onPointerUp: handlePanelResizeEnd,
                onPointerCancel: handlePanelResizeEnd
            },
                h('span', { className: 'note-panel-resizer-grip', 'aria-hidden': 'true' })
            )
            // ===== [/新增] =====
        );
    }

    function NoteApp() {
        const [show, setShow] = useState(loadPanelShow);
        const [hasAccess, setHasAccess] = useState(false);
        const mountRef = useRef(null);

        useEffect(() => {
            checkAccess().then(allowed => {
                setHasAccess(allowed || publicTabsList.length > 0);
            });
            const fn = () => setShow(prev => {
                const next = !prev
                if (next) syncSessionIdentity().catch(() => {})
                return next
            })
            const closeFn = () => setShow(false)
            const focusFn = () => {
                if (document.visibilityState === 'visible') syncSessionIdentity().catch(() => {})
            }
            window.addEventListener('toggle-notes', fn);
            window.addEventListener('close-notes', closeFn);
            window.addEventListener('focus', focusFn);
            document.addEventListener('visibilitychange', focusFn);
            return () => {
                window.removeEventListener('toggle-notes', fn);
                window.removeEventListener('close-notes', closeFn);
                window.removeEventListener('focus', focusFn);
                document.removeEventListener('visibilitychange', focusFn);
            };
        }, []);

        // Notes 與 QuickPages 共用右側區域：Notes 開啟時收起 QuickPages
        useEffect(() => {
            if (show && document.body.classList.contains('qp-panel-open')) {
                window.dispatchEvent(new CustomEvent('close-quickpages'));
            }
        }, [show]);

        // ===== [新增] show 變化時持久化 + 同步讓位 class =====
        useEffect(() => {
            savePanelShow(show);
            if (!show) {
                document.body.classList.remove('note-panel-layout', 'note-panel-open', 'note-panel-resizing');
            }
        }, [show]);
        // ===== [/新增] =====

        useEffect(() => {
            if (mountRef.current) {
                if (mountRef.current.parentNode) {
                    document.body.removeChild(mountRef.current);
                }
                mountRef.current = null;
            }

            if (!hasAccess || !show) return;

            const container = document.createElement('div');
            container.style.cssText = `
                position: fixed !important;
                top: 0 !important;
                left: 0 !important;
                width: 100% !important;
                height: 100% !important;
                z-index: 10 !important;
                pointer-events: none !important;
                overflow: hidden !important;
                touch-action: none !important;
                margin: 0 !important;
                padding: 0 !important;
                background: transparent !important;
            `;
            document.body.appendChild(container);
            mountRef.current = container;

            try {
                const element = h(NotePanel, { onClose: () => setShow(false) });

                if (HFS.ReactDOM && HFS.ReactDOM.render) {
                    HFS.ReactDOM.render(element, container);
                    console.log('Notes: Rendered with ReactDOM.render');
                } else if (HFS.React && HFS.React.render) {
                    HFS.React.render(element, container);
                    console.log('Notes: Rendered with React.render');
                } else {
                    renderFallbackUI(container);
                }
            } catch (e) {
                console.error('Notes: Render error:', e);
                renderFallbackUI(container);
            }

            function renderFallbackUI(container) {
                const panel = document.createElement('div');
                panel.style.cssText = `
                    position: fixed !important;
                    top: 0 !important;
                    right: 0 !important;
                    width: 480px !important;
                    max-width: 92vw !important;
                    height: 100vh !important;
                    background: #1a1a1a !important;
                    color: #ccc !important;
                    z-index: 10 !important;
                    pointer-events: auto !important;
                    padding: 20px !important;
                    box-sizing: border-box !important;
                    display: flex !important;
                    flex-direction: column !important;
                `;

                panel.innerHTML = `
                    <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #333;padding-bottom:10px;margin-bottom:10px;">
                        <h2 style="margin:0;color:#fff;">Notes</h2>
                        <button onclick="this.closest('.note-overlay').remove()" style="background:none;border:none;color:#fff;font-size:24px;cursor:pointer;">\u00D7</button>
                    </div>
                    <div style="flex:1;overflow-y:auto;">
                        <p style="color:#666;text-align:center;padding-top:40px;">
                            ⚠️ React render failed.<br>
                            <span style="font-size:0.85em;">Please check browser console for errors.</span>
                        </p>
                    </div>
                    <div style="border-top:1px solid #333;padding-top:10px;display:flex;gap:8px;">
                        <input type="text" placeholder="Shift+Enter to send" style="flex:1;padding:8px;background:#222;border:1px solid #444;border-radius:4px;color:#ccc;">
                        <button style="padding:8px 14px;background:#444;border:none;border-radius:4px;color:#fff;cursor:pointer;">Send</button>
                    </div>
                `;

                container.style.pointerEvents = 'none';
                panel.style.pointerEvents = 'auto';
                container.appendChild(panel);

                container.addEventListener('click', function(e) {
                    if (e.target === container) {
                        setShow(false);
                    }
                });
            }

            return () => {
                if (mountRef.current && mountRef.current.parentNode) {
                    document.body.removeChild(mountRef.current);
                }
                mountRef.current = null;
            };
        }, [hasAccess, show]);

        return null;
    }

    HFS.onEvent('appendMenuBar', () => {
        return h('button', {
            className: 'menu-bar-notes-btn',
            onClick() {
                window.dispatchEvent(new CustomEvent('toggle-notes'));
            },
            title: 'Open Notes'
        }, [
            h('span', { 'aria-hidden': 'true' }, 'Ⓝ\uFE0E'),
            h('span', { className: 'btn-label' }, 'Notes')
        ]);
    });

    HFS.onEvent('footer', () => h(NoteApp));
}