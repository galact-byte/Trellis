// Pi overrides otherwise take precedence over the fixtures' mocked home.
delete process.env.TRELLIS_HOME;
delete process.env.PI_CODING_AGENT_DIR;
delete process.env.PI_CODING_AGENT_SESSION_DIR;
