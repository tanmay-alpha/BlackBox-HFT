//! The market workbench is served while unrelated artefact reads hold every shared heavy-read
//! permit, as on the research home, which opens seven stored runs and the workbench at once. It
//! used to wait 2 s for one of those permits and answer 503 `busy`. Its own test binary, so the
//! process-wide workbench is cold and its first build is exercised too.
mod common;
use common::*;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn workbench_is_served_while_run_reads_hold_every_heavy_permit() {
    let Some(db) = TestDb::create().await else {
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let server = Server::start(&db, dir.path(), Options::default()).await;
    let permits = u32::try_from(server.state.cfg.heavy_read_concurrency).unwrap();
    let _held = server
        .state
        .heavy
        .clone()
        .acquire_many_owned(permits)
        .await
        .unwrap();

    let root = "/api/v1/market/datasets/l3-demo";
    let examples = format!("{root}/examples");
    let ((status, _, summary), (examples_status, _, examples)) =
        tokio::join!(server.get(root, None), server.get(&examples, None));
    assert_eq!(status, 200, "{summary}");
    assert_eq!(examples_status, 200, "{examples}");
    let index = examples["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == "cancel-ahead")
        .and_then(|x| x["event_index"].as_u64())
        .expect("cancel-ahead example");

    let detail = format!("{root}/events/{index}?orders_per_level=100");
    let book = format!("{root}/book?event_index={index}");
    let ((status, _, detail), (book_status, _, book)) =
        tokio::join!(server.get(&detail, None), server.get(&book, None));
    assert_eq!(status, 200, "{detail}");
    assert_eq!(detail["event"]["event_index"], index);
    assert_eq!(book_status, 200, "{book}");
    server.stop().await;
}
