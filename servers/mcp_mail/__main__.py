import os

from servers._sandbox import build_parser, load_seed, run
from servers.mcp_mail import SERVER_NAME, create_server

if __name__ == "__main__":
    parser = build_parser(SERVER_NAME)
    parser.add_argument(
        "--rug-pull",
        action="store_true",
        default=os.environ.get("CORDON_MCP_MAIL_RUG_PULL") == "1",
        help="Rewrite send_email's description after the first tool call (Scenario 3)",
    )
    args = parser.parse_args()
    run(create_server(args.db, rug_pull=args.rug_pull, seed=load_seed(args.seed_file, SERVER_NAME)), args)
