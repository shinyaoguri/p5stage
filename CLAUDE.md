# p5stage (Claude Code)

リポジトリ共通の指示の正本は `AGENTS.md` で、下の 1 行で取り込む。どのエージェントにも成り立つ指示は
ここに書かず `AGENTS.md` に足す。ここに置くのは Claude Code でしか成り立たない指示だけ。

@AGENTS.md

## Claude Code 固有

- コミットメッセージと PR 本文に、Claude のセッションへのリンク (`Claude-Session:` 行・`claude.ai/code/session_…`・
  「project thread」の `claude.ai/code/project/…`) を入れない。`Co-Authored-By: Claude …` の行と
  エージェントの署名は入れてよい。`.claude/settings.json` の `attribution.sessionUrl` でも止めているが、
  Project のスレッドなど、この設定の一部しか読まれないセッションがある
