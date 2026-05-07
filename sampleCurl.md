curl --location 'https://payment.ipospays.com/api/v1/external-payment-transaction' \
--header 'Content-Type: application/json' \
--header 'token: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ0cG4iOiIxMTU1MjY1Njc4NDEiLCJlbWy8qN7vW64Ek' \
--data '{
  "merchantAuthentication": {
    "merchantId": "115526567841",
    "transactionReferenceId": "sddsjkcfndskj545454"
  },
 
  "transactionRequest": {
    "transactionType": 1,
    "amount": "100",
    "calculateFee": false,
    "tipsInputPrompt": true,
    "calculateTax": true,
    "feeAmount": "FEE-Amount-value",
    "feeLabel": "Fee Label",
    "lTaxAmount": "L-TAX-Amount-value",
    "lTaxLabel": "Local-Tax-Label",
    "gTaxAmount": "G-TAX-Amount-value",
    "gTaxLabel": "State Tax label",
 
    "txReferenceTag1": {
      "tagLabel": "Tag-label-1",
      "tagValue": "Tag-1 value",
      "isTagMandate": true
    },
 
    "txReferenceTag2": {
      "tagLabel": "Tag-label-2",
      "tagValue": "Tag-2 value",
      "isTagMandate": true
    },
 
    "txReferenceTag3": {
      "tagLabel": "Tag-label-3",
      "tagValue": "Tag-3 value",
      "isTagMandate": true
    },
    "expiry": 1                  
  },
 
  "notificationOption": {
    "notificationBySMS": false,
    "mobileNumber": "",
    "notifyByPOST": true,
    "authHeader": "API Access token",
    "postAPI": "Merchant post API Url",
    "notifyByRedirect": false,
    "returnUrl": "",
    "failureUrl": "",
    "cancelUrl": ""
  },
 
  "preferences": {
    "integrationType": "HPP integration type",
    "avsVerification": true,
    "eReceipt": true,
    "eReceiptInputPrompt": true,
    "customerName": "Customer_Name",
    "customerEmail": "Customer_Email",
    "customerMobile": "Customer_mobile_number_with_ISD_code",
    "requestCardToken": true,
    "shortenURL": true,
    "sendPaymentLink": true/false,
  },
 
  "personalization": {
    "merchantName": "Merchant / DBS Name",
    "logoUrl": "http or https image url",
    "themeColor": "theme colour",
    "description": "Merchant given description",
    "payNowButtonText": "pay now button text",
    "buttonColor": "pay button colour",
    "cancelButtonText": "cancel button text",
    "disclaimer": "Disclaimer information can be placed here"
  }
}'