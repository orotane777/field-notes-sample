import { apiPath, staticSample } from "./runtime.js";
import { el, button, dialog } from "./shared.js";
import { syncPending } from "./store.js";
import { firstLine } from "./records-view.js";

// A record is named by its first line, as in the list. The automatic title is stored and not shown.
const nameOf = (record) => firstLine(record) || "글 없음";

async function request(path, options = {}) {
  const response = await fetch(apiPath(path), {cache: "no-store", ...options});
  const value = await response.json();
  if (!response.ok) throw Error(value.error || "작업 요청함을 열지 못했습니다.");
  return value;
}

class AgentRequests extends HTMLElement {
  connectedCallback() {
    if (staticSample || this.firstChild) return;
    this.append(button("에이전트 작업 요청", () => this.open(), "btn"));
  }

  async open() {
    const id = this.getAttribute("record-id");
    const revision = Number(this.getAttribute("revision"));
    const {d, body} = dialog("에이전트 작업 요청");
    const status = el("p", "hint", "대상 기록을 확인하는 중…");
    status.setAttribute("role", "status");
    body.append(status);
    try {
      const server = await request("status");
      if (!server.ready || server.mode !== "local") throw Error("작업 요청은 연결된 PC 로컬 서버에서 보관합니다.");
      let [records, history] = await Promise.all([request("records"), request("agent-requests")]);
      let current = records.find(record => record.id === id);
      if (!current || current.revision < revision) {
        await syncPending(() => {});
        records = await request("records");
        current = records.find(record => record.id === id);
      }
      if (!d.open) return;
      if (!current || current.deletedAt || current.revision !== revision)
        throw Error("화면과 서버의 기록 버전이 다릅니다. 저장이 끝난 뒤 기록을 다시 열어 주세요.");
      if (snapshotContent(current) !== snapshotContent(this.displayedRecord))
        throw Error("이 기기와 서버의 본문 또는 첨부가 다릅니다. 현재 화면의 자료로는 요청을 제출할 수 없습니다.");
      const choices = el("details", "request-choices");
      choices.append(el("summary", "", "함께 보낼 다른 기록 선택"));
      const selected = new Map([[id, current.revision]]);
      const scope = el("p", "request-scope");
      const showScope = () => { scope.textContent = selected.size + "건 선택 · " + nameOf(current); };
      showScope();
      for (const record of records.filter(item => item.id !== id && !item.deletedAt)
               .sort((a,b) => b.recordedAt.localeCompare(a.recordedAt))) {
        const label = el("label");
        const input = el("input");
        input.type = "checkbox";
        input.onchange = () => {
          if (input.checked) selected.set(record.id, record.revision);
          else selected.delete(record.id);
          showScope();
        };
        label.append(input, document.createTextNode(nameOf(record)));
        choices.append(label);
      }
      const label = el("label", "", "요청할 작업");
      const field = el("textarea", "field");
      field.rows = 3;
      field.maxLength = 4000;
      field.placeholder = "예: 선택한 자료를 날짜순으로 정리해 줘";
      label.append(field);
      const previous = el("section", "request-history");
      function showHistory() {
        previous.replaceChildren();
        const related = history.filter(item => item.sources.some(source => source.id === id));
        if (!related.length) return;
        previous.append(el("h3", "", "이 기록의 요청"));
        for (const item of related) {
          const row = el("article");
          row.append(el("p", "", item.instruction), el("small", "", "대기 중 · " +
            new Date(item.createdAt).toLocaleString("ko-KR") + " · 기록 " + item.sources.length + "건"));
          previous.append(row);
        }
      }
      let key = crypto.randomUUID(), lastBody;
      const send = button("요청함에 저장", async () => {
        const instruction = field.value.trim();
        if (!instruction) { field.focus(); return; }
        const sources = Array.from(selected, ([id, revision]) => ({id, revision}));
        const fingerprint = JSON.stringify([instruction, sources]);
        if (lastBody !== fingerprint) key = crypto.randomUUID();
        lastBody = fingerprint;
        send.disabled = true;
        try {
          const saved = await request("agent-requests", {method: "POST",
            headers: {"Content-Type": "application/json", "X-Field-Store": server.storeId},
            body: JSON.stringify({id: key, instruction, sources})});
          history = [saved, ...history.filter(item => item.id !== saved.id)];
          showHistory();
          field.value = "";
          lastBody = null;
          status.textContent = "요청을 저장했습니다. 에이전트가 가져갈 수 있습니다.";
        } catch (error) {
          status.textContent = error.message;
        } finally { send.disabled = false; }
      }, "btn primary");
      status.textContent = "선택한 기록의 현재 버전과 지시를 PC 서버에 보관합니다.";
      body.append(scope);
      if (choices.childElementCount > 1) body.append(choices);
      body.append(label, send, previous);
      showHistory();
      field.focus();
    } catch (error) {
      status.textContent = error.message;
    }
  }
}

customElements.define("agent-requests", AgentRequests);

function snapshotContent(record) {
  return JSON.stringify([record.title, record.recordedAt, record.entries.map(entry =>
    [entry.id, entry.at, entry.text, entry.media.map(file =>
      [file.id, file.name, file.type, file.kind, file.number])])]);
}
