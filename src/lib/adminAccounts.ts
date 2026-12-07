export type AdminAccount = {
  uid: string;
  label: string;
  email: string | null;
  lastSignIn: number | null;
  lastRefresh: number;
};

export type AdminAccountsOverview = {
  activity: { today: number; week: number; month: number };
  accounts: AdminAccount[];
};

export type AdminRollupStatus = {
  publishedThrough: string | null;
  nextDue: number | null;
  state: 'unregistered' | 'preparing' | 'scheduled' | 'blocked';
  blockedReason: string | null;
  weeks: { start: string; writtenAt: number | null }[];
};

export type AdminRecentReading = {
  firstDay: string;
  lastDay: string;
  documentCount: number;
  totalMs: number;
  books: { bookId: string; bookTitle: string; totalMs: number }[];
};

export type AdminAccountDetails = AdminRollupStatus & {
  recentReading: AdminRecentReading | null;
};
