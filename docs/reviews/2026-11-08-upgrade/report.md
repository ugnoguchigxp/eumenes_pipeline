# Pipeline改修後の技術品質再評価 — 2026-11-08

技術品質は **85.1/100（正式再評価、信頼度Medium）**。前回と同じrubric 1.1.0 / technical / deep / libraryで全30項目を採点した。評価可能な重みは100%、除外重み0%、点数上限の適用なし。CIは改修対象から除外したが、採点のautomation項目は除外せず2/4を維持している。

対象はPipelineライブラリと評価環境。基準HEADは `565da68cb9fd09d4f5982d09130b49824e86c7a3`、未コミット差分は [implementation.patch](implementation.patch)、入力の全content identityは [source-identity.json](source-identity.json) に固定した。source SHA-256は `3f3281f60e40aaea6b17a8554a3debc494dbf10f8f940c2a9a8b9f1e2e30a5f9`。実装者本人による別工程の反証点検であり、独立した第三者レビューではない。

未解消の確認済みコード不具合0件、重大な未解決疑義0件。これは調査範囲内での結論であり、製品全体の出荷認証、モデルの成功率、全コードの安全性保証ではない。プロジェクトの将来性・便益は今回再採点していない。

次に必要なのは **A01: 本体の通常条件での通し受入 → A03: 新tarの本体採用確認 → A02: 独立した未使用ケースでの実成果物評価**。これらをPipeline内の成功へ読み替えない。今回、本体・Router・常駐処理・CIを変更せず、実モデルAPIも呼び出していない。

## 実装した変更と受入

| 対象 | 実装と確認 |
| --- | --- |
| B01 カタログの固定 | 登録情報をhookを実行しないcopyで分離しdeep freeze。入力やnested schemaが変わっても同じ版の解決・計画が変わらない。`all`も実行時に変更不能なReadonlyMapの窓口にした。独自CatalogViewの不変性はhostが守る。 |
| B02 有料要求の所有権 | 送信前にDBと出力namespaceのmarkerを永続占有。再open・並行・別DBの同じslotを拒否。成否不明の占有や費用枠を時間だけで解放しない。DB v1/v2→v3の既存記録を保持。 |
| B03 固定入力からの配布 | 27入力のsnapshotを別directoryでbuild。元入力の変更を拒否し、tar・checksum・manifestがそろったdirectoryだけを公開。既存artifactは上書きしない。 |
| B04 goldの分離 | 生成役へ渡す値をwhitelistで新規構築。正解・notes等を型だけで隠さず、実objectに含めない。gold変更後もprompt bytes一致、gold getter未実行を確認。 |
| B05 契約の不変条件 | 1〜8手順、IDの全単射変換、原文/参照/引数/状態/特殊key/重複JSON keyを同じcorpusでsourceとtarballに実行。3種の保護を外した対照が失敗することも確認。 |
| B06 導入・更新・復旧 | 空consumerへ0.1.0→0.1.1→0.1.0を実導入し各段階で型・実行を確認。readonly診断と、確定DB結果だけを無再送で復元するdoctorを追加。 |
| A04 障害への対処 | 確定結果をDBへ先に保存し、出所情報→結果fileの順に公開。後続公開に失敗しても確定結果は失わず、runを誤ってcompletedにしない。費用台帳と不明状態を保持。 |
| A05 benchの責務分離 | runの運転から評価・修復入力・再導出・型を分離。exportのDB再構成・照合・Markdown出力を分離。既存exportは維持し、judge/exportはrunnerを経由せず共通再導出へ依存。 |
| A06 依存・性能 | runtime/dev/transitiveの版・利用条件と固定tar由来を確認。従来負荷を残し、最大引数・schema幅・1000cardsの測定を追加。依存版は変更していない。 |
| A02のPipeline側 | 固定したhost JSONを原文のまま使う `fixed-host-message` を追加。資料本文と回答を保持し、request/cards不一致を拒否。同じ公開入力がjudgeとbundleまで届く結合試験を追加。新しい品質実測は別途必要。 |

意味の理解・作業分解・部品の適否はLLMへ残した。今回追加した条件分岐は契約、ファイル名、状態、保存・配布制約の検査に限る。特定の依頼文や作業例に反応する製品側の辞書・固定応答は追加していない。

## 多角的な採点

| 評価軸 | 得点 | 基準/実効重み | 証拠充足 | 信頼度 | 主な根拠・限界 |
| --- | ---: | ---: | ---: | --- | --- |
| 設計・境界 | 9.2/10 | 12% / 12.0% | 100% | High | src境界を強制。snapshotと永続状態の順序を実障害で確認 |
| 正しさ | 9.2/10 | 20% / 20.0% | 100% | High | 公開契約・不変変換・原文・特殊入力をsourceとtarで対照 |
| 安全性 | 7.5/10 | 10% / 10.0% | 100% | Medium | gold/secret/endpoint/容量の制約。実host権限とlive攻撃試験は対象外 |
| 障害・復旧 | 9.2/10 | 8% / 8.0% | 100% | Medium | 7実process条件で確定/不明を区別し、無再送復元 |
| 保守性 | 7.5/10 | 12% / 12.0% | 100% | Medium | 評価・再導出・照合・表示を分離。長期変更コストは未観測 |
| 共通化 | 9.2/10 | 5% / 5.0% | 100% | High | copy/recording/consumerの複数利用経路を別出所で照合 |
| 検証 | 8.3/10 | 15% / 15.0% | 100% | High | 負の対照と旧記録、実tarを確認。CI automationは2のまま |
| 依存・配布 | 8.3/10 | 10% / 10.0% | 100% | Medium | 版・由来・audit・隔離build・artifact更新を確認 |
| 性能 | 7.5/10 | 5% / 5.0% | 100% | High | 従来4条件+最大引数/schema幅/1000cardsの局所性能を実測 |
| 運用・利用手順 | 9.2/10 | 3% / 3.0% | 100% | Medium | readonly doctor、限定復旧、実consumerの旧新旧を確認 |

4/4を与えた項目は [review.json](review.json) に実行証拠、別経路の対照、残る限界を記載した。保守性・安全性・性能は「実用上の代表条件を扱える」3を基本とし、継続運用や実hostの証拠を補ったことにはしていない。点数は能力別の根拠から算出し、修正件数やテスト数に加点していない。

前回は復旧と依存調査がunknownで、証拠充足94%、正式点は未確定、観測部分の平均62.0だった。今回の85.1を単純な「正式点が23.1上がった」とは比較できない。同じ既評価94%だけを比べると62.0→85.0。残る6%は今回の復旧試験と依存調査で評価可能になった。比較計算は [comparison.json](comparison.json) に分けた。事前の85.5という条件付き見込みは今回の正式点へ置き換える。

## 検証結果

実行環境: Bun 1.4.4、Darwin arm64。部分の回帰・負の対照→結合→通し→実process/配布物の順に確認した。最終検証中に入力を編集していない。

| 検証 | 結果 |
| --- | --- |
| 型・配布型・lint・整形・全テスト | 444 pass / 0 fail、4,485 assertions、58 files。変更前は428 pass。数の増加を採点根拠にはしない。 |
| 通信なしの配線確認 | 87/87、外部到達0。 |
| 実processの障害・競合 | 7条件成功。子processが自らexitし、送信前・費用枠確保後・DB確定後・source/record公開後を再open。成否不明は再送せず、確定結果だけ復元。費用台帳は完全一致。 |
| 過去の記録再生 | Luna24 + Sonnet24のsummary/exportが一致、score480行と出所検証済みjudge要求96件も一致。元DBはreadonlyで複写、元session/ケースは不変。 |
| 配布物 | 33ファイルの実tar内容、隔離build、source/tar corpus一致、空consumer導入と型・実行が成功。 |
| 利用側の更新 | 0.1.0→0.1.1→0.1.0で各install/typecheck/execute成功。不適合契約の意図的な要求は各回拒否。 |
| 性能 | 従来4条件はp95 5ms以内。追加3条件はp95 100ms・sampled RSS 512MiB以内。最大引数8手順がp95 17.16ms、RSS約76.2MiB。 |
| 依存照合 | 全依存・productionの両auditがexit0で登録済みadvisory報告0。固定Router tarのSHA一致。 |

APIはfake providerを使った障害試験だけで、実モデル呼出し0。consumer installとauditにはregistry通信があるため、全作業が無通信だったという意味ではない。auditはlockfileを登録済みadvisoryと照合する検査であり、検出0は未知脆弱性がない証明ではない。[Bun公式audit仕様](https://bun.sh/docs/pm/cli/audit)

途中終了の試験は実process終了を対象にし、OS電源断・ディスク故障・分散FSの耐久性までは検証していない。復旧はbenchの記録を再構成する機能であり、本体で保留中のユーザー作業を再開する機能ではない。

## 配布物と互換性

新版は **0.1.1、定義契約はp0-3のまま**。

- tar: [eumenes-pipeline-0.1.1-a632b79ceb85.tgz](../../../artifacts/eumenes-pipeline-0.1.1-a632b79ceb85/eumenes-pipeline-0.1.1-a632b79ceb85.tgz)
- SHA-256: `4ef1c90d1f5e7c5d333309a541cdfe7ede4cae5651964c4016c4f011ba02f3ee`
- [manifest](../../../artifacts/eumenes-pipeline-0.1.1-a632b79ceb85/manifest.json) の `dirty:true` は未コミットの実装から作成した事実。release source digestは `a632b79ceb8505176425921bc9d85a64d4d7059b67e666e551c5191530c37310`。

旧API名と定義JSONは維持した。`createCatalogView` が返すrecord・collectionは分離され不変になるので、registry更新は新しいview/versionを作る。object identityやMap実装そのものへ依存するhostは明示契約外。作業DBはv3へ追記の移行をする。完了済みrunを改変せず、新claimに自動期限を設けない。本体の配置・依存参照は今回変更していない。

## 残件と次の判断

| 項目 | 今回の状態 | 次の受入 |
| --- | --- | --- |
| A01 本体の通常条件 | 範囲外・未確認 | 通常route/保存8秒で複合作業の欠落、質問runの再接続、取消、正確な成果物表示を通しで照合。過去の一時30秒条件と分ける。 |
| A02 新しい品質測定 | 入力配線は実装済み、実測は未完了 | 独立した未使用ケースを先に固定し、実ツールと最終成果物を採点。旧24件と今回の合成例を未見とは呼ばない。 |
| A03 本体への採用 | tar・consumer受入まで完了、本体は未反映 | 本体担当がdigestを照合して採用しadapterを含む受入。 |
| A04〜A06 | Pipeline範囲で完了 | 既存検査と新しい障害・配布検査を維持。 |
| A07 反復業務の便益 | 範囲外・未測定 | A01後に実業務の手戻り・時間・操作・費用を同条件で比較。 |
| CI | 指示どおり改修対象外 | 新規設定なし。採点の項目も免除しない。 |

追加のframework、語句分類器、別の実行器を増やす案は採らなかった。既存schema/check/port・再導出・記録保存を使う方が、この規模では権限と意味判断の境界を保てる。既存runnerを全stage汎用機構に置き換える案も、今回の不具合防止には不要だった。依存更新も、既知advisory報告がなく互換性変更の根拠がないため今回は行わなかった。

機械可読の根拠は [review.json](review.json)、計算は [score-summary.json](score-summary.json)、改修・残件一覧は [backlog.json](backlog.json)、別工程の反証点検は [second-pass.json](second-pass.json)、検証条件は [verification.json](verification.json)。ログは [evidence/](evidence/)。未確認事項を点数で覆わず、次の意思決定は本体受入と新しい成果物評価を優先する。
