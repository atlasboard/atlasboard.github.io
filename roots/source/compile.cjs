const solc=require("solc"),fs=require("fs");
const input={language:"Solidity",sources:{"AtlasRoots.sol":{content:fs.readFileSync("contracts/AtlasRoots.sol","utf8")}},settings:{optimizer:{enabled:true,runs:200},evmVersion:"cancun",outputSelection:{"*":{"*":["abi","evm.bytecode.object","evm.deployedBytecode.object","metadata"]}}}};
const out=JSON.parse(solc.compile(JSON.stringify(input)));if(out.errors)console.log(out.errors.map(e=>e.formattedMessage).join("\n"));
const c=out.contracts["AtlasRoots.sol"].AtlasRoots;fs.writeFileSync("build/AtlasRoots.json",JSON.stringify({abi:c.abi,bytecode:"0x"+c.evm.bytecode.object,deployedBytecode:"0x"+c.evm.deployedBytecode.object,metadata:c.metadata},null,1));
console.log("bytecode",c.evm.bytecode.object.length/2,"bytes; runtime",c.evm.deployedBytecode.object.length/2);
