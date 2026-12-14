// SigV4 against AWS's published examples (no network). Run: node --test rascunhos/
import { test } from "node:test";
import assert from "node:assert/strict";
import { signV4 } from "./lib/r2.mjs";

const SUITE = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", region: "us-east-1", service: "service", date: new Date("2015-08-30T12:36:00Z") };
const S3 = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1", service: "s3", date: new Date("2013-05-24T00:00:00Z") };

test("sig-v4 test suite: get-vanilla", () => {
  const { signature } = signV4({ ...SUITE, method: "GET", url: "https://example.amazonaws.com/" });
  assert.equal(signature, "5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31");
});

test("sig-v4 test suite: get-vanilla-query-order-key-case", () => {
  const { signature } = signV4({ ...SUITE, method: "GET", url: "https://example.amazonaws.com/?Param2=value2&Param1=value1" });
  assert.equal(signature, "b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500");
});

test("S3 docs: GET Object", () => {
  const empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  const { signature } = signV4({
    ...S3, method: "GET", url: "https://examplebucket.s3.amazonaws.com/test.txt", payloadHash: empty,
    headers: { Range: "bytes=0-9", "x-amz-content-sha256": empty },
  });
  assert.equal(signature, "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
});

test("S3 docs: PUT Object", () => {
  const body = "Welcome to Amazon S3.";
  const hash = "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072";
  const { signature } = signV4({
    ...S3, method: "PUT", url: "https://examplebucket.s3.amazonaws.com/test%24file.text", body,
    headers: { Date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY", "x-amz-content-sha256": hash },
  });
  assert.equal(signature, "98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
});
