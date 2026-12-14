"""Wiki reference delimiters shared by local search and Markdown transfer."""
from urllib.parse import quote, unquote


def wiki_end(line: str, start: int) -> tuple[int, bool]:
    depth = 0
    i = start + 2
    while i < len(line):
        if line.startswith("[[", i) or line[i] in "\x00\r\n":
            break
        if line[i] == "[":
            depth += 1
        if line[i] != "]":
            i += 1
            continue
        end = i + 1
        while end < len(line) and line[end] == "]":
            end += 1
        count = end - i
        if count >= 2 and count > depth:
            return i + min(depth, count - 2) + 2, True
        depth = max(0, depth - count)
        i = end
    return i, False


def decode_wiki(raw: str) -> str:
    if not raw.startswith("[%:]"):
        return raw
    payload = raw[4:]
    if "%5B" not in payload and "%5D" not in payload:
        return raw
    title = unquote(payload)
    return title if quote(title, safe="~()*!.'-") == payload else raw
