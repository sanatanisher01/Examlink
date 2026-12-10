UPDATE attempts SET qrDisplay='browser',viewerCredential=NULL WHERE qrDisplay<>'browser' OR viewerCredential IS NOT NULL;
