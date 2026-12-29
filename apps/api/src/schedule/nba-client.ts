import type { NbaHttpClientShape } from "../nba/http-client";

export const fetchNbaSchedule = (http: NbaHttpClientShape, season: string) =>
  http.getJson("/stats/scheduleleaguev2", {
    LeagueID: "00",
    Season: season,
  });
