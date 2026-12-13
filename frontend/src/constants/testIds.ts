/**
 * Centralized Test IDs
 * 
 * Single source of truth for all data-testid attributes in the application.
 * Imported by components and tests to ensure selector consistency.
 */

export const TEST_IDS = {
    // App-level
    APP_MAIN: 'app-main',

    // Navigation
    NAV_SIGN_OUT_BUTTON: 'nav-sign-out-button',
    NAV_HOME_LINK: 'nav-home-link',
    NAV_SESSION_LINK: 'nav-session-link',
    NAV_ANALYTICS_LINK: 'nav-analytics-link',
    NAV_FAQ_LINK: 'nav-faq-link',
    NAV_SIGN_IN_LINK: 'nav-sign-in-link',
    SESSION_SETTINGS_BUTTON: 'add-custom-word-button', // Settings button in FillerWordsCard
    USER_FILLER_WORDS_INPUT: 'user-filler-words-input',

    // Auth forms
    AUTH_FORM: 'auth-form',
    EMAIL_INPUT: 'email-input',
    PASSWORD_INPUT: 'password-input',
    SIGN_IN_SUBMIT: 'sign-in-submit',
    SIGN_IN_BUTTON: 'sign-in-button',

    // Session page
    SESSION_SIDEBAR: 'session-sidebar',
    SESSION_START_STOP_BUTTON: 'session-start-stop-button',
    SESSION_STATUS_INDICATOR: 'session-status-indicator',
    TRANSCRIPT_PANEL: 'transcript-panel',
    TRANSCRIPT_CONTAINER: 'transcript-container',
    TRANSCRIPT_DISPLAY: 'transcript-display',
    MODEL_LOADING_INDICATOR: 'model-loading-indicator',

    // Metrics
    CLARITY_SCORE_VALUE: 'clarity-score-value',
    WPM_VALUE: 'wpm-value',
    FILLER_COUNT_VALUE: 'filler-count-value',
    STAT_CARD_SPEAKING_PACE: 'stat-card-speaking_pace',

    // Analytics page
    ANALYTICS_DASHBOARD: 'analytics-dashboard',
    ANALYTICS_SKELETON: 'analytics-dashboard-skeleton',
    ANALYTICS_UPGRADE_BUTTON: 'analytics-dashboard-upgrade-button',
    SESSION_HISTORY_LIST: 'session-history-list',
    ANALYTICS_EMPTY_STATE: 'analytics-dashboard-empty-state',
    ANALYTICS_FOCUS_TRIGGER: 'analytics-focus-trigger',
    SESSION_HISTORY_ITEM: 'session-history-item', // Base for dynamic IDs: session-history-item-${id}
    INTERRUPTED_TAKE_LIST: 'interrupted-take-list', // J5.c: takes recovered, as interrupted, after their tab closed
    INTERRUPTED_TAKE_ITEM: 'interrupted-take-item', // Base for dynamic IDs: interrupted-take-item-${id}
    INTERRUPTED_TAKE_READ_FAILED: 'interrupted-take-read-failed', // J5.c: the interrupted list could not be read
    INTERRUPTED_TAKE_RETRY: 'interrupted-take-retry', // J5.c: Retry reading the interrupted list
    COMPARE_CHECKBOX: 'compare-checkbox',
    STAT_CARD_TOTAL_SESSIONS: 'stat-card-total_sessions',
    PRO_BADGE: 'pro-badge',

    // Session Settings / Mode Select
    STT_MODE_SELECT: 'stt-mode-select',
    STT_MODE_NATIVE: 'stt-mode-native',
    STT_MODE_CLOUD: 'stt-mode-cloud',
    STT_MODE_PRIVATE: 'stt-mode-private',

    // Landing page
    HERO_SECTION: 'hero-section',
    LANDING_FOOTER: 'landing-footer',

    // Loading states
    PROTECTED_ROUTE_LOADING: 'protected-route-loading',
} as const;

export type TestIdKey = keyof typeof TEST_IDS;
export type TestIdValue = typeof TEST_IDS[TestIdKey];
