# collection-scanner

[WIP] Collection Scanner (Postman/Bruno) for busyman

# Help

```
Usage: collection-scanner [options]

Collection Scanner (Postman/Bruno)

Options:
  -V, --version               output the version number
  -c, --collection <type>     Path to the collection (Postman JSON, Bruno directory or Bruno JSON export; auto-detected)
  -e, --environment <type>    Path to the environment (Postman JSON, Bruno .bru or Bruno JSON)
  -A, --authorization <type>  Token to use for authentication
  -x, --proxy <type>          Proxy to use for requests (format: http://proxy:port or http://user:pass@proxy:port)
  -s, --scan <type>           Scan type, please choice: {run, extract-urls, no-auth, cors, ratelimit}
  -r, --response <type>       Show response body with character limit (0 = no limit)
  -t, --threads <type>        Number of concurrent threads (default: 1)
  --repeat <type>             Number of times to repeat each request (for ratelimit scan, default: 1)
  -k, --insecure              Allow insecure server connections
  -v, --verbose               Verbose output
  -j, --json                  Output results as structured JSON (suppresses colored output)
  -h, --help                  display help for command
```

# Install

```bash
git clone https://github.com/nchgroup/collection-scanner.git
cd collection-scanner
pnpm install
```

## Global command (optional)

```bash
cd src
pnpm add --global link:.
```

This links the checkout, so `collection-scanner` works from any folder and picks
up local edits. Remove it with `pnpm remove --global collection-scanner`.

# Run

```bash
cd src
node cli.js \
    -c ../project.postman_collection.json \
    -e ../project.postman_environment.json \
    -x http://127.0.0.1:8080 \
    -s no-auth \
    -r 350 \
    -k \
    -v
```

The same command can be run through pnpm from the project root (`pnpm scan`
forwards the options to the scanner):

```bash
pnpm scan \
    -c ./project.postman_collection.json \
    -e ./project.postman_environment.json \
    -s run \
    --json
```

When `run` is used with `--json`, stdout contains one entry per request with only
the HTTP method, URL, and status code:

```json
[
  {
    "method": "GET",
    "url": "https://api.example.com/users",
    "status_code": 200
  }
]
```
