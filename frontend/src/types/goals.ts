export interface UserGoals {
    weeklyGoal: number;
    clarityGoal: number;
    /** The account row's `updated_at`, present only on goals the account confirmed: what an automatic retry is checked against. */
    version?: string;
}
