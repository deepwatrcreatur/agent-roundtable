{
  description = "roundtable-mcp: multi-agent roundtable deliberations over MCP";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs =
    {
      self,
      nixpkgs,
      flake-utils,
    }:
    let
      overlay = final: _prev: {
        roundtable-mcp = final.callPackage ./mcp/package.nix { };
      };
    in
    flake-utils.lib.eachDefaultSystem (
      system:
      let
        pkgs = nixpkgs.legacyPackages.${system}.extend overlay;

        mkHelperScript =
          name:
          pkgs.writeShellApplication {
            inherit name;
            excludeShellChecks = [ "SC2029" ];
            runtimeInputs = with pkgs; [
              bash
              coreutils
              openssh
              ripgrep
              curl
            ];
            text = builtins.readFile (./scripts + "/${name}.sh");
          };
      in
      {
        # `nix run .#<name>` uses each package's meta.mainProgram.
        packages = {
          default = pkgs.roundtable-mcp;
          inherit (pkgs) roundtable-mcp;
          vaglio-readonly-preflight = mkHelperScript "vaglio-readonly-preflight";
          vaglio-post-deploy-smoke = mkHelperScript "vaglio-post-deploy-smoke";
        };

        # The roundtable-mcp build runs the unit tests and the stdio smoke test.
        checks = {
          inherit (self.packages.${system})
            roundtable-mcp
            vaglio-readonly-preflight
            vaglio-post-deploy-smoke
            ;
        };

        devShells.default = pkgs.mkShell {
          packages = with pkgs; [
            nodejs_24
            git
            gh
          ];
        };
      }
    )
    // {
      overlays.default = overlay;
    };
}
