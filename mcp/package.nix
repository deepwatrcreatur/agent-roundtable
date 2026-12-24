{
  lib,
  buildNpmPackage,
  nodejs_24,
}:

buildNpmPackage {
  pname = "roundtable-mcp";
  inherit (lib.importJSON ./package.json) version;

  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      ./package.json
      ./package-lock.json
      ./tsconfig.json
      ./src
      ./test
    ];
  };

  # Tests run the TypeScript sources directly, which needs Node 24.
  nodejs = nodejs_24;
  npmDepsHash = "sha256-ktdGCleTEf2ejr3aUi1MP95G5Yn/glVfEujuymARRjE=";

  doCheck = true;
  checkPhase = ''
    runHook preCheck
    npm test
    runHook postCheck
  '';

  # Drives the installed binary, not dist/, as an MCP client would.
  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    ROUNDTABLE_MCP_COMMAND=$out/bin/roundtable-mcp npm run test:stdio
    runHook postInstallCheck
  '';

  meta = {
    description = "MCP server for multi-agent roundtable deliberations";
    homepage = "https://github.com/deepwatrcreatur/agent-roundtable";
    mainProgram = "roundtable-mcp";
  };
}
