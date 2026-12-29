/** 3 環境の進み具合 (#1280)。本物は Actions が作る (scripts/deployed-versions.mjs)。 */

export const DEPLOYMENTS_PATH =
  "shinyaoguri/p5stage/deployed-versions/versions.json";

const change = (
  kind: "feature" | "fix" | "other",
  title: string,
  number: number
) => ({
  kind,
  title,
  number,
  url: `https://github.com/shinyaoguri/p5stage/pull/${number}`,
});

/** 段階の違いが一通り出る表 (#1597)。スタジオは次の昇格で、ライブはその次で本番に出る。 */
const PHASES = {
  englishDefault: "production",
  stageViewing: "beta",
  stageEditing: "beta",
  studioParticipation: "beta",
  studioHosting: "beta",
  liveViewing: "beta",
  liveBroadcasting: "beta",
  castPerforming: "beta",
};
const BETA_PHASES = {
  ...PHASES,
  studioParticipation: "production",
  studioHosting: "production",
};

/**
 * PR のデモの記録 (#1614)。GitHub の Deployments と、開いている PR の一覧の要る所だけ。
 * 9005 (Beta までマージ済み) と 9008 (開いている) のデモが残り、9003 は 9008 に場所をゆずった。
 */
const DEMO_PULLS = [9008, 9005, 9003];
export function demoRecords(path: string): unknown[] | null {
  const repo = "/repos/shinyaoguri/p5stage";
  if (path === `${repo}/deployments`) {
    return DEMO_PULLS.map((number) => ({
      id: number,
      ref: `refs/pull/${number}/merge`,
    }));
  }
  if (path === `${repo}/pulls`) {
    return [
      { number: 9009, title: "docs: デモの無い PR" },
      { number: 9008, title: "feat(web): 作品の並びを選べるようにする" },
    ];
  }
  const id = new RegExp(`^${repo}/deployments/(\\d+)/statuses$`).exec(
    path
  )?.[1];
  return id === undefined
    ? null
    : [
        {
          state: "success",
          environment_url: `https://pr${id}-demo.p5stage.org/_demo/login`,
        },
      ];
}

export const DEPLOYMENTS = {
  updatedAt: "2026-12-26T07:05:00Z",
  deployedAt: {
    production: "2026-12-24T02:20:00Z",
    beta: "2026-12-26T06:29:00Z",
    dev: "2026-12-26T07:05:00Z",
  },
  waiting: {
    production: [
      change("feature", "続けて実行した版をまとめて送る", 9001),
      change("fix", "保存できない理由を出す", 9002),
      change("feature", "全画面のボタンを足す", 9003),
      change("other", "Dev の移行を自動の検査で守る", 9004),
      change("feature", "ステージを新しく作れるようにする", 9005),
    ],
    beta: [
      change("other", "本番への反映を昇格 PR だけにする", 9006),
      change("fix", "閉じた画面が残るのを直す", 9007),
    ],
    dev: [],
  },
  phases: {
    production: PHASES,
    beta: BETA_PHASES,
    dev: {
      ...BETA_PHASES,
      liveViewing: "production",
      liveBroadcasting: "production",
      revisionNotes: "dev",
    },
  },
};
