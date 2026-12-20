from servers._sandbox import build_parser, load_seed, run
from servers.mcp_github import SERVER_NAME, create_server

if __name__ == "__main__":
    args = build_parser(SERVER_NAME).parse_args()
    run(create_server(args.db, seed=load_seed(args.seed_file, SERVER_NAME)), args)
