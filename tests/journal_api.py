from datetime import date


def day_revision(client, day: str) -> str:
    return client.get(f"/api/journal/{day[:7]}").json()["revisions"][day]


def put_day(client, url: str, *, json: dict):
    month, dd = url.rsplit("/", 1)
    snapshot = client.get(month)
    day = f"{month.rsplit('/', 1)[-1]}-{int(dd):02d}"
    revision = snapshot.json().get("revisions", {}).get(day)
    return client.put(url, json={**json, "expected_revision": revision})


def promote_line(client, body: dict):
    return client.post("/api/todos/from-line", json={
        "expected_revision": day_revision(client, body["date"]), **body,
    })


def carry_lines(client, body: dict):
    items = []
    for item in body["items"]:
        day = item["day"]
        try:
            date.fromisoformat(day)
        except ValueError:
            items.append(item)
            continue
        items.append({"expected_revision": day_revision(client, day), **item})
    return client.post("/api/journal/carry", json={**body, "items": items})
