// src/navigation/types.ts
export type RootStackParamList = {
    Home: undefined;
    NewMatch: undefined;
    Scoreboard: import('../application/checkoutCorrection').ScoringView | undefined;
    MatchSummary: { matchId: string; visitId: string; scoring: import('../application/checkoutCorrection').ScoringView };
    AroundTheClock: undefined;
    AroundTheClockSummary: undefined;

    Players: undefined;
    PlayerForm: { playerId?: string } | undefined;

    History: undefined;
    MatchDetail: { matchId: string };
};

