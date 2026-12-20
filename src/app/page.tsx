export default function Home() {
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: "2rem", maxWidth: 640 }}>
      <h1>PR Review Bot</h1>
      <p>
        A GitHub bot that reviews pull requests with an LLM — summary, bugs,
        style issues, and missing tests, posted as a review comment.
      </p>
      <p>
        <strong>Phase 1:</strong> the webhook endpoint at{" "}
        <code>/api/webhook</code> verifies GitHub signatures and recognises
        reviewable pull request events. Diff fetching, LLM review, and the
        dashboard come in later phases.
      </p>
    </main>
  );
}
