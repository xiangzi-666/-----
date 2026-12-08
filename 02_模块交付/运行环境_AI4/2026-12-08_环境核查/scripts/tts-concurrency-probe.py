import json
import threading
import time
import urllib.request

URL = "http://127.0.0.1:5000/speech"
PAYLOAD = json.dumps({
    "text": "并发探针，检查串行锁。",
    "instruction": "请以自然的普通话说明。",
}).encode()


def call(index):
    started = time.time()
    request = urllib.request.Request(
        URL, data=PAYLOAD, headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(request, timeout=180) as response:
        body = response.read()
        print(
            "call=%d http=%d elapsed=%.2fs bytes=%d"
            % (index, response.status, time.time() - started, len(body)),
            flush=True,
        )


threads = [threading.Thread(target=call, args=(i,)) for i in range(2)]
started = time.time()
for thread in threads:
    thread.start()
for thread in threads:
    thread.join()
print("total=%.2fs" % (time.time() - started), flush=True)
