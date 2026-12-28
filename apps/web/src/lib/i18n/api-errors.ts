/**
 * API のエラーの英語 (#1312)。応答の `error` (符号) から選ぶ。
 *
 * 応答の `message` は日本語の文で、数や名前を入れて事情を詳しく言う。英語の画面では符号だけを見て、
 * 次に何をすればよいかを短く言う。文言の照合では分岐しない。符号を足したらここにも足す
 * (`test/api-errors.test.ts` がソースの符号と比べる)。
 */

const TRY_LATER = "Try again later";

const API_ERRORS: Readonly<Record<string, string>> = {
  already_attached: "This was already saved in another tab. Reload the page",
  archived: "This studio no longer accepts sketches",
  asset_in_use: "This asset is used by a sketch, so it can't be deleted",
  batch_unavailable: "Save this sketch one revision at a time",
  beta_closed:
    "Beta is closed. Reopen the editor to keep unsaved changes on this device, then continue in production",
  cannot_hide_code: "You can only hide the code of an unlisted host's pick",
  cast_unavailable: "Cast isn't available here",
  closed: "This collection is closed",
  collection_full: "This collection has no more room",
  collection_unavailable: "Collections aren't available here",
  conflict: "Changed on another screen",
  content_mismatch: "The file's content doesn't match its type",
  content_unavailable: `Couldn't read the sketch or its assets. ${TRY_LATER}`,
  creation_limit: "You've created too many for now. Try again later",
  developers_only: "Only p5stage developers can use this environment",
  digest_mismatch: "The upload was damaged. Upload it again",
  empty: "The image is empty",
  empty_body: "The file is empty",
  empty_file: "Empty files can't be saved. Add content or delete them",
  file_list_incomplete:
    "This Gist has too many files to add, delete or rename them here. Reduce them on GitHub, then reopen the sketch",
  follow_limit: "You can't follow more people",
  forbidden: "You can't do this",
  frozen: "Its Gist was deleted on GitHub, so you can't like this sketch",
  gist_clone_disabled: "This studio doesn't allow downloading all Gists",
  gist_clone_notice_required:
    "This studio's settings changed: hosts can now download the Gists of submitted sketches. Reload the page and check the notice first",
  gist_deleted:
    "Its Gist was deleted on GitHub, so this sketch can't be edited",
  gist_not_found: "The original Gist can't be found. It may have been deleted",
  github_auth: "GitHub refused the login. Log in again",
  github_rate_limit: `GitHub's request limit was reached. ${TRY_LATER}`,
  github_rejected: "GitHub refused this content",
  github_unavailable: `Couldn't reach GitHub. ${TRY_LATER}`,
  group_too_large: "This is too large to save at once",
  invalid_action: "Couldn't read the request",
  invalid_body: "Couldn't read the request",
  invalid_feedback: "Check your comment",
  invalid_files: "Some file names or contents can't be saved. Check the files",
  invalid_glb: "This GLB file can't be used",
  invalid_image: "This image can't be read",
  invalid_input: "Check what you entered",
  invalid_layout: "This image has an unsupported layout",
  invalid_manifest: "assets.json has an error. Fix it, then save",
  invalid_report: "Choose a reason",
  invalid_revision: "This revision doesn't exist",
  invalid_runs: "Couldn't read the revisions to save",
  invalid_stage: "This stage doesn't exist",
  invalid_template: "This sketch can't be used as a template",
  invalid_video: "This video can't be read",
  kept_file:
    "This name is taken by a file in the Gist that can't be loaded. Rename or delete yours",
  kind_conflict: "This sketch is already in the collection",
  limit_reached:
    "You've reached this collection's limit. Withdraw a sketch first",
  live_unavailable:
    "Going live isn't available here. You can still edit and save",
  mapping_unreadable: "This mapping needs a newer version of p5stage",
  misconfigured: `The server isn't set up correctly. ${TRY_LATER}`,
  needs_beta: "This uses features that are only in Beta",
  not_found: "Not found. It may have been deleted",
  note_path: "This contains a folder location on your device. Remove it",
  note_secret: "This contains something like a token or key. Remove it",
  note_too_long: "Notes can be up to 140 characters",
  not_live: "This sketch isn't being shown to a studio now",
  not_open: "This collection isn't open yet",
  not_owner: "You can only submit your own sketches",
  notices_unavailable: "Following and notifications aren't available here",
  not_addable: "You can add your own saved sketches and public sketches",
  not_public: "Only public sketches are accepted. Make it public first",
  not_saved: "Save this sketch first",
  own_collection: "You can't report your own collection",
  own_feedback: "You can't report your own comment",
  own_follow: "You can't follow yourself",
  own_sketch: "You can't do this with your own sketch",
  own_studio: "You can't report your own studio",
  own_work_only: "You can only follow edits to your own sketches",
  production_only: "This isn't available in Beta. Use production instead",
  quota: "You don't have enough storage",
  quota_exceeded: "You don't have enough storage",
  rate_limited: "Too many requests. Wait a moment and try again",
  reserved_file_name:
    "p5stage writes the license in a file with this name. Rename yours",
  rehearsal_changed:
    "The sketch or how it's shown has changed since. Project it again to check",
  revision_conflict: "This sketch was updated somewhere else",
  revision_required: "The editor is outdated. Reload it. Your draft is kept",
  research_unavailable: "Usage data isn't available here",
  revision_unavailable: "This revision can't be opened now",
  save_rate_limit: "You've saved too often. Wait a moment and save again",
  save_unavailable: `Couldn't save. ${TRY_LATER}`,
  sketch_not_found: "This sketch can't be found",
  source_unlisted: "The original is now unlisted. Choose the visibility again",
  stage_unavailable: "Stages can't be saved here. You can still download it",
  stale_revision: "A newer revision was saved",
  studio_archived: "This studio is closed to new comments",
  studio_unavailable: "Studios aren't available here",
  sync_blocked: "This Gist can't be resolved now",
  sync_copy_invalid: "GitHub's version can't be saved as a sketch as it is",
  sync_copy_unreadable:
    "GitHub's version has files too large or not text, so it can't be saved as a new sketch",
  sync_invalid: "This combination can't be saved as a sketch",
  sync_moved:
    "The Gist or the saved revision changed. Nothing was overwritten. Choose again",
  sync_unchosen: "Choose which version to use for every file",
  terms_disabled: "The Terms aren't published yet",
  terms_required: "Agree to the Terms to continue",
  terms_version_mismatch: "The Terms were updated. Read them, then agree",
  too_large: "This is too large",
  unauthorized: "Log in to continue",
  unknown_asset: "assets.json lists an asset that isn't yours",
  unsaved: "Save this sketch first",
  unsupported_type: "This file type isn't supported",
  upgrade_required: "This endpoint only accepts WebSocket connections",
  user_not_found: "This person can't be found",
  work_not_ready: "This sketch has nothing to show yet",
  work_unavailable: "This sketch can't be found or isn't public",
};

/** 符号の英語。知らない符号なら null (呼び出し側が、していたことに合わせた文を出す)。 */
export function apiErrorInEnglish(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(API_ERRORS, code)
    ? (API_ERRORS[code] ?? null)
    : null;
}
